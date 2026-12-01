import { randomUUID } from 'node:crypto'
import type { AgentKind } from '../../shared/agents'
import type { Session } from '../../shared/types'
import type { AgentProfileStore } from './agent-profiles'
import type { PtyManager } from './pty-manager'
import type { SessionStore } from './session-store'
import { getAdapter } from './agents'
import { claimSessionId, detectSessionId, snapshotTranscripts } from './session-id-detector'
import {
  buildHandoffBrief,
  forkedName,
  handoffPrompt,
  writeHandoffBrief,
  type HandoffSource
} from './handoff'
import { log } from './logger'

export interface LaunchRequest {
  sessionId: string
  cwd: string
  cols: number
  rows: number
  resumeSessionId?: string
  dangerousMode?: boolean
  remoteHost?: string | null
  agentKind?: AgentKind
  profileId?: string | null
  model?: string | null
  injectPrompt?: string
}

const INTERRUPT_SETTLE_MS = 800
const CONTINUE_PROMPT = 'Continue where you left off.'

export interface LaunchResult {
  pid?: number
  error?: string
}

/**
 * Owns everything that has to happen around a spawn: resolving which agent and
 * account to use, recording the conversation id (up front where the agent allows
 * it, by detection where it doesn't), and injecting a first prompt once the TUI
 * is ready.
 *
 * Keeping this out of the IPC layer is what lets both `terminal:create` and the
 * fork flow share one code path.
 */
export class SessionLauncher {
  constructor(
    private ptyManager: PtyManager,
    private sessionStore: SessionStore,
    private profiles: AgentProfileStore,
    private broadcast: (channel: string, ...args: unknown[]) => void,
    private handoffDir: string
  ) {}

  async launch(request: LaunchRequest): Promise<LaunchResult> {
    const existing = this.sessionStore.getById(request.sessionId)
    const agentKind: AgentKind = request.agentKind ?? existing?.agentKind ?? 'claude'
    const adapter = getAdapter(agentKind)
    const profile = this.profiles.resolve(agentKind, request.profileId ?? existing?.profileId)
    const model = request.model ?? existing?.model ?? null
    // Inherit ⚡ from the session row when the caller doesn't say. This is what
    // makes it stick across reopen / fork / restart: every spawn path gets the
    // right value without having to remember to thread it through. An explicit
    // `false` still turns it off, so the toggle keeps working.
    const dangerousMode = request.dangerousMode ?? existing?.dangerousMode ?? false

    if (!this.ptyManager.isTestMode() && !adapter.resolveBinary()) {
      return {
        error: `${adapter.displayName} CLI not found. Install it with: ${adapter.installHint}`
      }
    }

    if (!this.sessionStore.lock(request.sessionId)) {
      log.warn('launch: lock failed', { sessionId: request.sessionId })
      return { error: 'Session is locked by another instance' }
    }

    // Decide the conversation id before spawning where the agent supports it.
    // Claude does (`--session-id`), which makes its transcript deterministically
    // resumable and needs no detection. Codex and Cursor do not, so their id is
    // detected after spawn by diffing the transcript tree.
    const isRemote = !!request.remoteHost
    let assignedId: string | undefined
    let snapshot: Set<string> | undefined
    if (!isRemote && !request.resumeSessionId) {
      if (adapter.supportsPreassignedSessionId) {
        assignedId = randomUUID()
      } else {
        snapshot = snapshotTranscripts(adapter, profile, request.cwd)
      }
    }

    const launch = adapter.buildLaunch({
      profile,
      cwd: request.cwd,
      resumeSessionId: request.resumeSessionId,
      newSessionId: assignedId,
      dangerousMode,
      model: model ?? undefined
    })

    const pid = this.ptyManager.create(request.sessionId, {
      cwd: request.cwd,
      cols: request.cols,
      rows: request.rows,
      launch,
      remoteCommand: remoteCommandFor(agentKind),
      remoteHost: request.remoteHost
    })

    this.sessionStore.update(request.sessionId, {
      pid,
      status: 'running',
      agentKind,
      profileId: profile.id,
      model,
      dangerousMode
    })

    if (isRemote) {
      // Transcript lives on the box; tmux handles reattach.
      log.info('Remote session spawned (tmux-persisted)', {
        sessionId: request.sessionId,
        remoteHost: request.remoteHost,
        agentKind
      })
    } else {
      const knownId = request.resumeSessionId ?? assignedId
      if (knownId) {
        claimSessionId(agentKind, knownId)
        this.sessionStore.update(request.sessionId, { agentSessionId: knownId })
        this.broadcast('session:updated', request.sessionId)
        log.info('agentSessionId assigned', {
          sessionId: request.sessionId,
          agentKind,
          agentSessionId: knownId,
          resumed: !!request.resumeSessionId
        })
      } else if (snapshot) {
        // Fire and forget: detection watches for as long as the PTY lives. It has
        // to — a real interactive Codex session writes no rollout until the user's
        // first message, which may be many minutes after launch.
        void this.detectAndRecord(request.sessionId, agentKind, profile, request.cwd, snapshot)
      }
    }

    if (request.injectPrompt) {
      // The floor is per-agent: typing too early does not just get ignored, it can
      // take the session down (a real Codex session exited on input at 0.8s).
      void this.injectWhenReady(request.sessionId, request.injectPrompt, adapter.readyFloorMs)
    }

    return { pid }
  }

  /**
   * Relaunch a session with a new ⚡ setting. An agent whose turns outlive its TUI
   * keeps running the old turn under the old approval policy, so that turn is
   * interrupted first and continued under the new one.
   */
  async restart(sessionId: string, dangerousMode: boolean): Promise<LaunchResult> {
    const session = this.sessionStore.getById(sessionId)
    if (!session) return { error: 'Session not found' }
    this.sessionStore.update(sessionId, { dangerousMode })

    const resumeSessionId = session.remoteHost ? undefined : (session.agentSessionId ?? undefined)
    const interrupted = this.ptyManager.isAlive(sessionId) && this.turnInFlight(session)
    if (interrupted) {
      this.ptyManager.write(sessionId, getAdapter(session.agentKind).interruptKeys!)
      await new Promise((resolve) => setTimeout(resolve, INTERRUPT_SETTLE_MS))
    }
    this.ptyManager.kill(sessionId)
    this.sessionStore.unlock(sessionId)

    return this.launch({
      sessionId,
      cwd: session.cwd,
      cols: 200,
      rows: 60,
      resumeSessionId,
      dangerousMode,
      remoteHost: session.remoteHost,
      injectPrompt: interrupted ? CONTINUE_PROMPT : undefined
    })
  }

  private turnInFlight(session: Session): boolean {
    const adapter = getAdapter(session.agentKind)
    if (!adapter.interruptKeys || !adapter.turnInFlight) return false
    if (session.remoteHost || !session.agentSessionId) return false
    const profile = this.profiles.resolve(session.agentKind, session.profileId)
    const file = adapter.findTranscript(profile, session.agentSessionId, session.cwd)
    return !!file && adapter.turnInFlight(file)
  }

  private async detectAndRecord(
    sessionId: string,
    agentKind: AgentKind,
    profile: Parameters<typeof detectSessionId>[1],
    cwd: string,
    snapshot: Set<string>
  ): Promise<void> {
    const adapter = getAdapter(agentKind)
    const detected = await detectSessionId(adapter, profile, cwd, snapshot, {
      // Stop when the session goes away: either its PTY died or the row was
      // deleted. Until then keep watching, because the transcript may not exist
      // until the user's first message.
      shouldContinue: () =>
        this.ptyManager.isAlive(sessionId) && !!this.sessionStore.getById(sessionId)
    })
    if (!detected) {
      log.warn('Could not detect conversation id; session will not be resumable', {
        sessionId,
        agentKind
      })
      return
    }
    // The session may have been deleted while we polled.
    if (!this.sessionStore.getById(sessionId)) return
    this.sessionStore.update(sessionId, { agentSessionId: detected })
    this.broadcast('session:updated', sessionId)
    log.info('agentSessionId detected', { sessionId, agentKind, agentSessionId: detected })
  }

  private async injectWhenReady(
    sessionId: string,
    prompt: string,
    minWaitMs: number
  ): Promise<void> {
    const ready = await this.ptyManager.waitForReady(sessionId, { minWaitMs })
    if (!ready) {
      // Deliberately does not inject anyway. The brief stays on the session row,
      // so the UI can offer to send it once the user has dealt with whatever the
      // agent is asking (a first-run directory-trust prompt, a login, …).
      log.warn('Prompt not injected: session never reached an idle composer', { sessionId })
      this.broadcast('session:handoffPending', sessionId)
      return
    }
    const delivered = this.ptyManager.submitText(sessionId, prompt)
    log.info('Injected prompt', { sessionId, delivered, bytes: prompt.length, minWaitMs })
    if (!delivered) this.broadcast('session:handoffPending', sessionId)
  }

  /**
   * Create a new session that continues an existing one under a different agent.
   *
   * The source session is never modified — it keeps its transcript link and stays
   * resumable, so both can run side by side and a bad handoff costs nothing.
   */
  fork(input: {
    sourceSessionId: string
    agentKind: AgentKind
    profileId?: string | null
    model?: string | null
    dangerousMode?: boolean
  }): { session: Session; handoffPath: string | null; warning: string | null } | { error: string } {
    const source = this.sessionStore.getById(input.sourceSessionId)
    if (!source) return { error: 'Source session not found' }

    const targetAdapter = getAdapter(input.agentKind)
    if (!this.ptyManager.isTestMode() && !targetAdapter.resolveBinary()) {
      return {
        error: `${targetAdapter.displayName} CLI not found. Install it with: ${targetAdapter.installHint}`
      }
    }

    const handoffSource = this.readSourceTranscript(source)
    const { markdown, warning } = buildHandoffBrief(handoffSource)

    const newId = randomUUID()
    const profile = this.profiles.resolve(input.agentKind, input.profileId)
    const handoffPath = writeHandoffBrief(this.handoffDir, newId, markdown)

    const session = this.sessionStore.create({
      id: newId,
      cwd: source.cwd,
      remoteHost: source.remoteHost ?? null,
      agentKind: input.agentKind,
      profileId: profile.id,
      model: input.model ?? null,
      originSessionId: source.id,
      originAgentKind: source.agentKind,
      handoffPath,
      name: forkedName(source.name, input.agentKind),
      // Carry ⚡ over from the source unless told otherwise: continuing the same
      // work in another agent shouldn't silently re-enable approval prompts.
      dangerousMode: input.dangerousMode ?? source.dangerousMode
    })

    log.info('Session forked', {
      from: source.id,
      fromKind: source.agentKind,
      to: newId,
      toKind: input.agentKind,
      warning
    })

    return { session, handoffPath, warning }
  }

  /** The prompt a forked session should be primed with. */
  handoffPromptFor(session: Session): string | null {
    if (!session.handoffPath || !session.originAgentKind) return null
    return handoffPrompt(session.handoffPath, session.originAgentKind)
  }

  private readSourceTranscript(source: Session): HandoffSource {
    const base: HandoffSource = {
      agentKind: source.agentKind,
      model: source.model,
      cwd: source.cwd,
      name: source.name,
      transcript: null
    }

    if (source.remoteHost) {
      base.missingReason =
        'The source session runs on a remote host, where its transcript is not readable from here.'
      return base
    }
    if (!source.agentSessionId) {
      base.missingReason =
        'The source session has no recorded conversation id, so its transcript could not be located.'
      return base
    }

    const adapter = getAdapter(source.agentKind)
    const profile = this.profiles.resolve(source.agentKind, source.profileId)
    const file = adapter.findTranscript(profile, source.agentSessionId, source.cwd)
    if (!file) {
      base.missingReason = `No ${adapter.displayName} transcript found for conversation ${source.agentSessionId}.`
      return base
    }

    try {
      base.transcript = adapter.readTranscript(file)
    } catch (error) {
      base.missingReason = `Failed to read the source transcript: ${String(error)}`
    }
    return base
  }
}

/**
 * Bare command name for a remote box. Local absolute paths (Codex inside its .app,
 * cursor-agent in ~/.local/bin) are meaningless over SSH.
 */
function remoteCommandFor(kind: AgentKind): string {
  switch (kind) {
    case 'claude':
      return 'claude'
    case 'codex':
      return 'codex'
    case 'cursor':
      return 'cursor-agent'
    case 'antigravity':
      return 'agy'
  }
}
