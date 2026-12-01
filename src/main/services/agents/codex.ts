import fs from 'node:fs'
import path from 'node:path'
import type { AgentProfile, NormalizedTranscript, ProfileAuthStatus } from '../../../shared/agents'
import type {
  AgentAdapter,
  LaunchOptions,
  LaunchSpec,
  TranscriptMeta,
  TranscriptSnapshot
} from './types'
import {
  expandHome,
  extractText,
  findExecutable,
  isHarnessEnvelope,
  listFilesRecursive,
  oneLine,
  readJsonl,
  readJsonlHead
} from './shared'

export const CODEX_DEFAULT_HOME = '~/.codex'

/** Codex ships its CLI inside the desktop app bundle and not on PATH. */
const CODEX_APP_BINARY = '/Applications/Codex.app/Contents/Resources/codex'

function codexHome(profile: AgentProfile): string {
  return expandHome(profile.configDir || CODEX_DEFAULT_HOME)
}

function sessionsRoot(profile: AgentProfile): string {
  return path.join(codexHome(profile), 'sessions')
}

/** rollout-<iso-ish-timestamp>-<uuid>.jsonl */
const ROLLOUT_RE =
  /^rollout-.*?-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i

/**
 * Codex CLI adapter.
 *
 * Accounts are isolated with CODEX_HOME: auth.json, config and sessions/ all live
 * under it, and an empty CODEX_HOME genuinely has no credentials (the TUI opens on
 * its sign-in flow; `codex exec` returns 401).
 *
 * Unlike Claude there is no `--session-id` flag, so a new session's id must be
 * detected after spawn by diffing the sessions tree — which is date-nested
 * (sessions/YYYY/MM/DD/rollout-*.jsonl), hence the recursive snapshot. Worse, that
 * rollout is not written until the user's first message, so detection has to keep
 * watching for the life of the session rather than for a window after startup.
 */
export const codexAdapter: AgentAdapter = {
  kind: 'codex',
  displayName: 'Codex',
  installHint: 'npm i -g @openai/codex  (or install Codex.app)',
  supportsPreassignedSessionId: false,
  defaultModels: ['gpt-5.1-codex', 'gpt-5.1-codex-mini', 'o3'],
  // Measured: typing at ~0.8s made a real session exit; ~4s worked reliably.
  readyFloorMs: 6000,
  interruptKeys: '\x1b',

  turnInFlight(file: string): boolean {
    let inFlight = false
    readJsonl(file, (obj) => {
      if (obj.type !== 'event_msg') return
      const type = (obj.payload as { type?: unknown } | undefined)?.type
      if (type === 'task_started') inFlight = true
      else if (type === 'task_complete' || type === 'turn_aborted') inFlight = false
    })
    return inFlight
  },

  resolveBinary() {
    return findExecutable('codex', [CODEX_APP_BINARY])
  },

  buildLaunch(options: LaunchOptions): LaunchSpec {
    const args: string[] = []
    if (options.resumeSessionId) args.push('resume', options.resumeSessionId)
    if (options.dangerousMode) args.push('--dangerously-bypass-approvals-and-sandbox')
    if (options.model) args.push('-m', options.model)
    // AgentUpdater keeps the CLI current; the TUI's own update prompt exits the session.
    args.push('-c', 'check_for_update_on_startup=false')
    // The PTY is spawned with cwd already set; -C makes the agent's workspace
    // root explicit so it matches what the session row records.
    args.push('-C', options.cwd)

    const env: Record<string, string | undefined> = { CODEX_HOME: codexHome(options.profile) }
    // CODEX_HOME is sufficient on its own for account isolation: credentials live
    // in $CODEX_HOME/auth.json and nowhere else. An explicit key is supported as an
    // alternative, so forward one when the profile names a var that is set.
    const keyEnv = options.profile.apiKeyEnv
    if (keyEnv && process.env[keyEnv]) {
      env.CODEX_API_KEY = process.env[keyEnv]
    }
    return { command: codexAdapter.resolveBinary() ?? 'codex', args, env }
  },

  buildLoginLaunch(profile: AgentProfile): LaunchSpec {
    return {
      command: codexAdapter.resolveBinary() ?? 'codex',
      args: ['login'],
      env: { CODEX_HOME: codexHome(profile) }
    }
  },

  authStatus(profile: AgentProfile): ProfileAuthStatus {
    const keyEnv = profile.apiKeyEnv
    if (keyEnv && process.env[keyEnv]) return 'logged-in'
    // Decisive for Codex: credentials live in $CODEX_HOME/auth.json and nowhere
    // else, so absence really does mean signed out (verified — an empty CODEX_HOME
    // gets a 401 rather than falling back to another credential store).
    return fs.existsSync(path.join(codexHome(profile), 'auth.json')) ? 'logged-in' : 'logged-out'
  },

  transcriptRoot(profile: AgentProfile): string {
    return sessionsRoot(profile)
  },

  snapshotTranscripts(profile: AgentProfile): TranscriptSnapshot {
    return new Set(listFilesRecursive(sessionsRoot(profile), (rel) => rel.endsWith('.jsonl')))
  },

  findTranscript(profile: AgentProfile, agentSessionId: string): string | null {
    const root = sessionsRoot(profile)
    const hit = listFilesRecursive(root, (rel) => rel.endsWith(`-${agentSessionId}.jsonl`))
    if (!hit.length) return null
    // Newest wins if a fork produced more than one file for the id.
    const sorted = hit
      .map((rel) => ({ rel, full: path.join(root, rel) }))
      .sort((a, b) => statMtime(b.full) - statMtime(a.full))
    return sorted[0].full
  },

  sessionIdFromTranscriptPath(relPath: string): string | null {
    const match = ROLLOUT_RE.exec(path.posix.basename(relPath))
    return match ? match[1] : null
  },

  readTranscriptMeta(file: string): TranscriptMeta {
    const meta: TranscriptMeta = { cwd: null, firstUserMessage: null }
    readJsonlHead(file, (obj) => {
      if (meta.cwd && meta.firstUserMessage) return
      const payload = (obj.payload ?? {}) as Record<string, unknown>
      if (
        !meta.cwd &&
        (obj.type === 'session_meta' || obj.type === 'turn_context') &&
        typeof payload.cwd === 'string'
      ) {
        meta.cwd = payload.cwd
      }
      if (meta.firstUserMessage) return
      if (obj.type !== 'response_item' || payload.type !== 'message') return
      if (payload.role !== 'user') return
      const text = extractText(payload.content)
      if (text && !isHarnessEnvelope(text)) meta.firstUserMessage = oneLine(text)
    })
    return meta
  },

  readTranscript(file: string): NormalizedTranscript {
    const result: NormalizedTranscript = {
      agentSessionId: null,
      cwd: null,
      messages: [],
      filesTouched: []
    }
    const files = new Set<string>()

    const pushMessage = (payload: Record<string, unknown>, ts?: string): void => {
      const role = payload.role
      // `developer` carries harness/app context injected by Codex, not user
      // intent — excluding it keeps a handoff brief about the actual work.
      if (role !== 'user' && role !== 'assistant') return
      const text = extractText(payload.content)
      if (!text) return
      if (isHarnessEnvelope(text)) return
      result.messages.push({ role, text, ts })
    }

    readJsonl(file, (obj) => {
      const ts = typeof obj.timestamp === 'string' ? obj.timestamp : undefined
      const payload = (obj.payload ?? {}) as Record<string, unknown>

      switch (obj.type) {
        case 'session_meta': {
          if (typeof payload.session_id === 'string') result.agentSessionId = payload.session_id
          if (typeof payload.cwd === 'string') result.cwd = payload.cwd
          return
        }
        case 'turn_context': {
          if (!result.cwd && typeof payload.cwd === 'string') result.cwd = payload.cwd
          return
        }
        case 'response_item': {
          if (payload.type === 'message') {
            pushMessage(payload, ts)
          } else {
            harvestFiles(payload, files)
          }
          return
        }
        case 'compacted': {
          // A compaction rewrites history; the surviving messages live here, so
          // dropping it would lose everything before the compaction point.
          const history = payload.replacement_history
          if (!Array.isArray(history)) return
          for (const item of history) {
            if (!item || typeof item !== 'object') continue
            const entry = item as Record<string, unknown>
            if (entry.type === 'message') pushMessage(entry, ts)
            else harvestFiles(entry, files)
          }
          return
        }
        default:
          return
      }
    })

    if (!result.agentSessionId) {
      result.agentSessionId = codexAdapter.sessionIdFromTranscriptPath(path.basename(file))
    }
    result.filesTouched = [...files]
    return result
  }
}

function statMtime(file: string): number {
  try {
    return fs.statSync(file).mtimeMs
  } catch {
    return 0
  }
}

/**
 * Pull edited paths out of Codex tool traffic. Codex applies edits via
 * `apply_patch` and shell calls rather than a structured file_path argument, so
 * the paths are recovered from the command text.
 */
function harvestFiles(payload: Record<string, unknown>, into: Set<string>): void {
  const candidates: string[] = []
  // custom_tool_call carries the tool script in `input`; function_call uses
  // `arguments`; older/plain shell items use `command`.
  for (const key of ['input', 'arguments'] as const) {
    const value = payload[key]
    if (typeof value === 'string') candidates.push(value)
  }
  const command = payload.command
  if (typeof command === 'string') candidates.push(command)
  else if (Array.isArray(command))
    candidates.push(command.filter((c) => typeof c === 'string').join(' '))

  for (const text of candidates) {
    // apply_patch bodies mark each touched file with a *** header. The patch
    // usually arrives as a JSON-encoded string inside the tool input, so the line
    // break after the path is the two-character sequence \n rather than a real
    // newline — stopping only at `.`/newline would swallow the entire patch body
    // into the "path". Stop at a real newline, an escape, or a quote.
    for (const m of text.matchAll(/\*\*\* (?:Add|Update|Delete) File: ([^\n"\\]+)/g)) {
      const file = m[1].trim()
      if (file) into.add(file)
    }
  }
}
