import * as pty from 'node-pty'
import { execSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { buildRemoteSshArgs } from './remote-command'
import type { LaunchSpec } from './agents/types'
import { log } from './logger'

/**
 * Get the user's full login-shell PATH.
 * Packaged macOS .app bundles inherit a minimal PATH (/usr/bin:/bin:…)
 * which won't include ~/.local/bin, Homebrew, nvm, etc.
 */
function getFullPath(): string {
  try {
    const shell = process.env.SHELL || '/bin/zsh'
    // Ask the user's login shell for its PATH
    const fullPath = execSync(`${shell} -ilc 'echo $PATH'`, {
      encoding: 'utf-8',
      timeout: 5000
    }).trim()
    if (fullPath) return fullPath
  } catch {
    // Fall through to manual construction
  }

  // Fallback: prepend common locations to whatever PATH we have
  const home = os.homedir()
  const extras = [
    path.join(home, '.local', 'bin'),
    path.join(home, '.nvm', 'versions', 'node'),
    '/opt/homebrew/bin',
    '/usr/local/bin'
  ]
  return [...extras, process.env.PATH || ''].join(':')
}

const resolvedPath = getFullPath()

const REPLAY_BUFFER_SIZE = 100_000 // Keep last 100KB of output for replay
/**
 * Overlap carried between flushes when scanning for interactive prompts, so a
 * phrase split across two chunks is still matched. Deliberately small: anything
 * large would keep already-dismissed screen content in scope and re-latch it.
 */
const PROMPT_SCAN_CARRY = 200

interface ManagedPty {
  process: pty.IPty
  sessionId: string
  outputBuffer: string
  replayBuffer: string // Circular buffer of recent output for late-joining listeners
  lastOutputTime: number
  flushTimer: ReturnType<typeof setTimeout> | null
  /**
   * When the agent was last seen asking the user something, latched.
   *
   * Latched rather than recomputed from the buffer tail because these TUIs animate:
   * Codex paints a moving splash behind its sign-in screen, which pushed the prompt
   * out of any fixed tail window within seconds and made a scan-based check report
   * "not waiting" while the screen plainly showed a login. Cleared when input is
   * written, since answering is what dismisses these prompts.
   */
  promptSeenAt: number | null
  /** Tail of the previous chunk, so a prompt split across chunks still matches. */
  promptScanCarry: string
}

export class PtyManager {
  private ptys = new Map<string, ManagedPty>()

  // Delay between sending prompt text and the submitting Enter (see submitText).
  private static readonly SUBMIT_ENTER_DELAY_MS = 100

  constructor(
    private onOutput: (sessionId: string, data: string) => void,
    private onExit: (sessionId: string, exitCode: number) => void
  ) {}

  /**
   * Spawn a PTY from a fully-resolved LaunchSpec. Agent-specific arg and env
   * construction lives in the adapters (src/main/services/agents/), so this
   * method is identical for Claude, Codex and Cursor.
   *
   * `remoteCommand` is the bare command name to run on the box when
   * `remoteHost` is set — a locally-resolved absolute path is meaningless there.
   */
  create(
    sessionId: string,
    options: {
      cwd: string
      cols: number
      rows: number
      launch: LaunchSpec
      remoteCommand?: string
      remoteHost?: string | null
    }
  ): number {
    const { launch } = options
    const env: Record<string, string | undefined> = {
      ...process.env,
      PATH: resolvedPath,
      ...launch.env
    }
    // An explicit undefined in the overlay means "unset" (CLAUDECODE must not be
    // inherited or a nested claude refuses to start).
    for (const [key, value] of Object.entries(launch.env)) {
      if (value === undefined) delete env[key]
    }

    // In test mode, spawn a simple shell instead of a real agent.
    const isTest = process.env.CLAUDE_SM_TEST === '1'
    let command: string
    let spawnArgs: string[]
    if (isTest) {
      command = process.platform === 'win32' ? 'cmd.exe' : '/bin/sh'
      spawnArgs = []
    } else if (options.remoteHost) {
      // Remote session: run the agent on the box inside a persistent, named tmux
      // session. `new-session -A` attaches if it already exists (so reopening a
      // session window reattaches to the live agent) or creates it otherwise.
      // The tmux name is derived from our stable session id, so it survives app
      // restarts and is reachable from a plain `ssh` / tmux attach too.
      command = 'ssh'
      // Env is deliberately NOT forwarded: the overlay holds local config-dir
      // paths (CLAUDE_CONFIG_DIR, CODEX_HOME) that mean nothing on the box and
      // would point the remote agent at a directory that does not exist. Remote
      // sessions use the box's own login/profile, as they did before profiles
      // existed. Agent kind and model still travel, since those are args.
      spawnArgs = buildRemoteSshArgs(options.remoteHost, sessionId, options.cwd, {
        command: options.remoteCommand ?? path.basename(launch.command),
        args: launch.args
      })
    } else {
      command = launch.command
      spawnArgs = launch.args
    }

    log.info('PTY create', {
      sessionId,
      command,
      args: spawnArgs,
      cwd: options.cwd,
      remoteHost: options.remoteHost ?? null
    })

    // For remote sessions the ssh client runs locally; options.cwd is a path on
    // the box, so spawn ssh from the local home dir instead.
    const spawnCwd = options.remoteHost ? os.homedir() : options.cwd

    const ptyProcess = pty.spawn(command, spawnArgs, {
      name: 'xterm-256color',
      cols: options.cols,
      rows: options.rows,
      cwd: spawnCwd,
      env
    })

    const managed: ManagedPty = {
      process: ptyProcess,
      sessionId,
      outputBuffer: '',
      replayBuffer: '',
      lastOutputTime: Date.now(),
      flushTimer: null,
      promptSeenAt: null,
      promptScanCarry: ''
    }

    // Data batching (Hyper pattern: 16ms/200KB)
    ptyProcess.onData((data) => {
      managed.outputBuffer += data
      managed.lastOutputTime = Date.now()
      if (managed.outputBuffer.length >= 200_000) {
        this.flush(sessionId)
      } else if (!managed.flushTimer) {
        managed.flushTimer = setTimeout(() => this.flush(sessionId), 16)
      }
    })

    ptyProcess.onExit(({ exitCode }) => {
      // If kill() already removed this entry, or a new PTY replaced it
      // (e.g. dangerous mode toggle), suppress to avoid unlocking the new session
      if (this.ptys.get(sessionId) !== managed) {
        log.info('PTY onExit suppressed (old PTY)', { sessionId, exitCode })
        return
      }

      if (managed.flushTimer) {
        clearTimeout(managed.flushTimer)
        managed.flushTimer = null
      }
      // Flush any remaining output before signaling exit
      if (managed.outputBuffer) {
        const data = managed.outputBuffer
        managed.outputBuffer = ''
        this.onOutput(sessionId, data)
      }
      this.ptys.delete(sessionId)
      this.onExit(sessionId, exitCode)
    })

    this.ptys.set(sessionId, managed)
    return ptyProcess.pid
  }

  private flush(sessionId: string): void {
    const managed = this.ptys.get(sessionId)
    if (!managed || !managed.outputBuffer) return
    if (managed.flushTimer) {
      clearTimeout(managed.flushTimer)
      managed.flushTimer = null
    }
    const data = managed.outputBuffer
    managed.outputBuffer = ''
    // Append to replay buffer (cap size)
    managed.replayBuffer += data
    if (managed.replayBuffer.length > REPLAY_BUFFER_SIZE) {
      managed.replayBuffer = managed.replayBuffer.slice(-REPLAY_BUFFER_SIZE)
    }
    // Latch "the agent is asking something" from NEWLY arrived output only.
    //
    // Scanning a window of the accumulated buffer looks equivalent but is not: the
    // dismissed dialog is still sitting in that window, so the next repaint
    // re-latches it moments after the user answered and the handoff never sends.
    // These are full-screen TUIs that repaint continuously, so a prompt still on
    // screen keeps arriving in new chunks — which is exactly the signal wanted.
    const scanText = managed.promptScanCarry + data
    managed.promptScanCarry = data.slice(-PROMPT_SCAN_CARRY)
    if (this.looksInteractive(scanText)) {
      managed.promptSeenAt = Date.now()
    }
    this.onOutput(sessionId, data)
  }

  write(sessionId: string, data: string): void {
    const managed = this.ptys.get(sessionId)
    if (!managed) return
    // The user just answered whatever was on screen; stop treating it as blocked.
    // The carry is dropped too, so a fragment of the answered prompt cannot
    // immediately re-latch on the next repaint.
    managed.promptSeenAt = null
    managed.promptScanCarry = ''
    managed.process.write(data)
  }

  /**
   * Inject a prompt into a session and submit it, the way a human types into
   * Claude Code's Ink TUI. Multi-line text is wrapped in bracketed paste so
   * embedded newlines land in the input box instead of submitting early; the
   * submitting Enter is sent as a separate write after a short delay, because
   * a single `text\r` chunk is classified as a paste and the \r becomes a
   * literal newline rather than a submit. Returns false if no live PTY.
   */
  submitText(sessionId: string, text: string): boolean {
    const managed = this.ptys.get(sessionId)
    if (!managed) return false
    const body = text.replace(/\n$/, '')
    const isMultiline = body.includes('\n')
    const payload = isMultiline ? `\x1b[200~${body}\x1b[201~` : body
    managed.process.write(payload)
    const delay = Number(process.env.HERD_SUBMIT_DELAY_MS) || PtyManager.SUBMIT_ENTER_DELAY_MS
    setTimeout(() => {
      // Re-resolve: the PTY may have exited during the delay.
      this.ptys.get(sessionId)?.process.write('\r')
    }, delay)
    return true
  }

  /**
   * Patterns that mean the agent is asking the user something, not waiting for a
   * prompt. Typing into one of these is not a no-op: a real Codex session shows
   * "Do you trust the contents of this directory? 1. Yes, continue 2. No, quit"
   * the first time it opens a directory, and injecting a handoff brief there
   * selected "No, quit" — the session exited before it received any work.
   *
   * Heuristic by necessity (these are TUIs, there is no ready signal to query),
   * but erring toward "not ready" only ever delays a handoff, whereas erring the
   * other way destroys the session.
   */
  /**
   * Kept deliberately narrow. Because the match is latched until the user types,
   * a false positive blocks a handoff indefinitely — and an over-broad list did
   * exactly that: `press esc to go back` turned out to be ordinary Codex chrome,
   * present on the normal composer, so every handoff stalled forever. Each pattern
   * here belongs to a screen that genuinely cannot accept a prompt.
   */
  private static readonly INTERACTIVE_PROMPT_PATTERNS: RegExp[] = [
    /doyoutrust/,
    /pressentertocontinue/,
    /\(y\/n\)/,
    /\[y\/n\]/,
    /no,quit/,
    /1\.yes/,
    /selectloginmethod/,
    /finishsigningin/,
    /signinwith/,
    /choosethetextstyle/
  ]

  /**
   * True when a live session appears to be waiting on the user — a sign-in flow, a
   * directory-trust prompt, a yes/no confirmation.
   *
   * This is the dependable way to notice an account needs re-authenticating. The
   * credential files cannot be trusted to say so: an observed
   * ~/.claude/.credentials.json claimed its refresh token had died 17 days earlier
   * while the account worked perfectly off a current keychain entry. The agent
   * itself, however, always says so on screen.
   */
  isAwaitingInput(sessionId: string): boolean {
    const managed = this.ptys.get(sessionId)
    return managed ? managed.promptSeenAt != null : false
  }

  /**
   * True when the tail of recent output looks like a question awaiting an answer.
   *
   * Matching is done against text with ANSI escapes removed and ALL whitespace
   * stripped, because these TUIs position each word individually — Codex's trust
   * prompt arrives as "Doyoutrustthecontentsofthisdirectory?" once escapes are
   * gone, so space-bearing patterns silently fail to match.
   */
  private looksInteractive(replayBuffer: string): boolean {
    // Only the tail matters: an earlier, already-answered prompt is still in the
    // buffer and must not block injection forever.
    const normalized = replayBuffer
      .slice(-4000)
      .replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '')
      .replace(/\x1b\][^\x07]*(\x07|\x1b\\)/g, '')
      .replace(/\s+/g, '')
      .toLowerCase()
    return PtyManager.INTERACTIVE_PROMPT_PATTERNS.some((re) => re.test(normalized))
  }

  /**
   * Resolve once a freshly spawned agent is ready for input: at least `minWaitMs`
   * has passed since the spawn, it has produced output, it has then been quiet
   * for `quietMs`, and it is not sitting on a question.
   *
   * The `minWaitMs` floor is not belt-and-braces, it is the load-bearing part.
   * Quiet-after-output alone is wrong: these TUIs paint a splash, pause while they
   * initialise, and that pause looks identical to being ready. Measured on a real
   * Codex session, the naive check fired 0.83s after spawn and the injected text
   * made Codex exit cleanly about a second later — so the session died instead of
   * receiving its handoff. Each adapter therefore declares a floor via
   * `readyFloorMs` and the launcher passes it here.
   *
   * Returns false if the PTY died or never produced output before `timeoutMs`.
   */
  async waitForReady(
    sessionId: string,
    { quietMs = 600, minWaitMs = 2000, timeoutMs = 180_000, pollMs = 200 } = {}
  ): Promise<boolean> {
    const start = Date.now()
    const deadline = start + timeoutMs
    let sawOutput = false
    let blockedOnPrompt = false

    while (Date.now() < deadline) {
      const managed = this.ptys.get(sessionId)
      if (!managed) return false // exited or was killed

      // replayBuffer only grows once flush() has run, so it is a reliable
      // "produced real output" signal rather than just "process exists".
      if (managed.replayBuffer.length > 0) sawOutput = true
      const settled = Date.now() - start >= minWaitMs
      const quiet = Date.now() - managed.lastOutputTime >= quietMs
      const interactive = managed.promptSeenAt != null

      if (interactive && !blockedOnPrompt) {
        blockedOnPrompt = true
        // The timeout is generous precisely so the user has time to answer.
        log.info('waitForReady waiting on an interactive prompt', { sessionId })
      }
      if (settled && sawOutput && quiet && !interactive) {
        if (blockedOnPrompt) log.info('waitForReady prompt cleared', { sessionId })
        return true
      }

      await new Promise((r) => setTimeout(r, pollMs))
    }

    // Never fall back to "inject anyway": that is the case that killed a session.
    log.warn('waitForReady timed out', { sessionId, sawOutput, blockedOnPrompt })
    return false
  }

  resize(sessionId: string, cols: number, rows: number): void {
    this.ptys.get(sessionId)?.process.resize(cols, rows)
  }

  kill(sessionId: string): void {
    const managed = this.ptys.get(sessionId)
    if (!managed) return
    log.info('PTY kill', { sessionId })
    if (managed.flushTimer) clearTimeout(managed.flushTimer)
    managed.process.kill()
    this.ptys.delete(sessionId)
  }

  killAll(): void {
    for (const [id] of this.ptys) this.kill(id)
  }

  isAlive(sessionId: string): boolean {
    return this.ptys.has(sessionId)
  }

  /**
   * True when spawning a plain shell instead of a real agent. Callers use this to
   * skip binary-presence checks, so e2e runs don't need any agent CLI installed.
   */
  isTestMode(): boolean {
    return process.env.CLAUDE_SM_TEST === '1'
  }

  getLastOutputTime(sessionId: string): number | null {
    return this.ptys.get(sessionId)?.lastOutputTime ?? null
  }

  getReplayBuffer(sessionId: string): string {
    return this.ptys.get(sessionId)?.replayBuffer ?? ''
  }
}
