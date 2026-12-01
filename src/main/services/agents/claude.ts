import fs from 'node:fs'
import os from 'node:os'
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

export const CLAUDE_DEFAULT_CONFIG_DIR = '~/.claude'

function configDir(profile: AgentProfile): string {
  return expandHome(profile.configDir || CLAUDE_DEFAULT_CONFIG_DIR)
}

/** True when this account is just "wherever Claude normally keeps its config". */
function isDefaultConfigDir(profile: AgentProfile): boolean {
  return path.resolve(configDir(profile)) === path.resolve(expandHome(CLAUDE_DEFAULT_CONFIG_DIR))
}

/**
 * Env for a launch, setting CLAUDE_CONFIG_DIR only when the account actually
 * needs a directory of its own.
 *
 * Setting it is not a no-op even when it points at the default location: it makes
 * the CLI read credentials from `<dir>/.credentials.json` and stop consulting the
 * macOS keychain. On a machine whose keychain login is current but whose
 * credentials file is stale — which is the normal state, the file is not kept in
 * sync — that turns a working account into
 * "Failed to authenticate: OAuth session expired and could not be refreshed".
 * So the default account is launched exactly as a bare `claude` would be.
 */
function launchEnv(profile: AgentProfile): Record<string, string | undefined> {
  return {
    ...(isDefaultConfigDir(profile) ? {} : { CLAUDE_CONFIG_DIR: configDir(profile) }),
    // CRITICAL: a nested claude refuses to start with this set.
    CLAUDECODE: undefined
  }
}

/** Claude Code's project-dir encoding: every non-alphanumeric char becomes '-'. */
export function encodeProjectDir(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, '-')
}

export function claudeProjectDir(profile: AgentProfile, cwd: string): string {
  return path.join(configDir(profile), 'projects', encodeProjectDir(cwd))
}

/**
 * Claude Code adapter.
 *
 * Accounts are isolated with CLAUDE_CONFIG_DIR. Verified on 2.1.220: pointing it
 * at an empty dir yields "Not logged in · Please run /login" and creates a fresh
 * .claude.json / projects/ / sessions/ tree, so two profiles are genuinely
 * independent logins rather than one shared keychain credential.
 *
 * Because `projects/` lives under the config dir, transcript paths are
 * profile-relative — this is why nothing may hardcode ~/.claude any more.
 */
export const claudeAdapter: AgentAdapter = {
  kind: 'claude',
  displayName: 'Claude',
  installHint: 'curl -fsSL https://claude.ai/install.sh | bash',
  supportsPreassignedSessionId: true,
  defaultModels: ['opus', 'sonnet', 'haiku', 'fable'],
  // Claude's REPL accepts input soon after its banner.
  readyFloorMs: 2000,

  resolveBinary() {
    return findExecutable('claude', [path.join(os.homedir(), '.local', 'bin', 'claude')])
  },

  buildLaunch(options: LaunchOptions): LaunchSpec {
    const args: string[] = []
    if (options.dangerousMode) args.push('--dangerously-skip-permissions')
    if (options.model) args.push('--model', options.model)
    if (options.resumeSessionId) {
      args.push('--resume', options.resumeSessionId)
    } else if (options.newSessionId) {
      // Force the id up front so the transcript is deterministically resumable.
      // This replaced fragile post-spawn file watching that silently dropped
      // ids and left sessions reopening blank; keep it.
      args.push('--session-id', options.newSessionId)
    }
    return {
      command: claudeAdapter.resolveBinary() ?? 'claude',
      args,
      env: launchEnv(options.profile)
    }
  },

  buildLoginLaunch(profile: AgentProfile): LaunchSpec {
    // Claude has no `login` subcommand — the user runs /login inside the TUI.
    // Launching plain `claude` under the profile's config dir is the whole trick.
    return {
      command: claudeAdapter.resolveBinary() ?? 'claude',
      args: [],
      env: launchEnv(profile)
    }
  },

  authStatus(profile: AgentProfile): ProfileAuthStatus {
    const dir = configDir(profile)
    const isDefault = path.resolve(dir) === path.resolve(expandHome(CLAUDE_DEFAULT_CONFIG_DIR))

    // For the default account the keychain is authoritative and the file can be
    // stale in either direction — observed: a ~/.claude/.credentials.json whose
    // refreshTokenExpiresAt was 17 days past while the account was working
    // normally off a current keychain entry. Reading it would produce a
    // confidently wrong verdict, so decline to guess.
    if (isDefault) return 'unknown'

    // A profile-specific config dir IS authoritative: verified that pointing
    // CLAUDE_CONFIG_DIR at a dir without credentials yields "Not logged in"
    // rather than any keychain fallback.
    const file = path.join(dir, '.credentials.json')
    if (!fs.existsSync(file)) return 'logged-out'

    // The access token expiring is normal and self-healing (the CLI refreshes it).
    // Only a dead *refresh* token means the user has to sign in again.
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf-8')) as {
        claudeAiOauth?: { refreshTokenExpiresAt?: number }
      }
      const refreshExpiry = parsed.claudeAiOauth?.refreshTokenExpiresAt
      if (typeof refreshExpiry === 'number' && refreshExpiry > 0 && refreshExpiry < Date.now()) {
        return 'expired'
      }
    } catch {
      // Unparseable credentials are still credentials as far as we can tell.
    }
    return 'logged-in'
  },

  transcriptRoot(profile: AgentProfile, cwd?: string): string {
    return cwd ? claudeProjectDir(profile, cwd) : path.join(configDir(profile), 'projects')
  },

  snapshotTranscripts(profile: AgentProfile, cwd: string): TranscriptSnapshot {
    const dir = claudeProjectDir(profile, cwd)
    try {
      return new Set(fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')))
    } catch {
      return new Set()
    }
  },

  findTranscript(profile: AgentProfile, agentSessionId: string, cwd: string): string | null {
    const direct = path.join(claudeProjectDir(profile, cwd), `${agentSessionId}.jsonl`)
    if (fs.existsSync(direct)) return direct
    // The session may have been started in a different cwd than the row records
    // (e.g. the user cd'd), so fall back to a scan across the profile.
    const root = path.join(configDir(profile), 'projects')
    const hit = listFilesRecursive(root, (rel) => rel.endsWith(`${agentSessionId}.jsonl`), 2)
    return hit.length ? path.join(root, hit[0]) : null
  },

  sessionIdFromTranscriptPath(relPath: string): string | null {
    if (!relPath.endsWith('.jsonl')) return null
    return path.posix.basename(relPath, '.jsonl')
  },

  readTranscriptMeta(file: string): TranscriptMeta {
    const meta: TranscriptMeta = { cwd: null, firstUserMessage: null }
    readJsonlHead(file, (obj) => {
      if (meta.cwd && meta.firstUserMessage) return
      if (!meta.cwd && typeof obj.cwd === 'string') meta.cwd = obj.cwd
      if (meta.firstUserMessage || obj.type !== 'user') return
      const message = obj.message as { content?: unknown } | undefined
      const text = extractText(message?.content ?? obj.content)
      if (text && !isHarnessEnvelope(text)) meta.firstUserMessage = oneLine(text)
    })
    return meta
  },

  readTranscript(file: string): NormalizedTranscript {
    const result: NormalizedTranscript = {
      agentSessionId: path.basename(file, '.jsonl'),
      cwd: null,
      messages: [],
      filesTouched: []
    }
    const files = new Set<string>()

    readJsonl(file, (obj) => {
      if (!result.cwd && typeof obj.cwd === 'string') result.cwd = obj.cwd

      const type = obj.type
      if (type !== 'user' && type !== 'assistant') return
      const message = obj.message as { content?: unknown } | undefined
      const content = message?.content ?? obj.content

      // Harvest edited paths from tool_use blocks before flattening to text.
      if (Array.isArray(content)) {
        for (const block of content) {
          if (!block || typeof block !== 'object') continue
          const b = block as { type?: string; input?: Record<string, unknown> }
          if (b.type !== 'tool_use' || !b.input) continue
          const filePath = b.input.file_path ?? b.input.path ?? b.input.notebook_path
          if (typeof filePath === 'string') files.add(filePath)
        }
      }

      const text = extractText(content)
      if (!text) return
      // Skip tool-result envelopes and slash-command plumbing; we want prose.
      if (isHarnessEnvelope(text)) return
      result.messages.push({
        role: type,
        text,
        ts: typeof obj.timestamp === 'string' ? obj.timestamp : undefined
      })
    })

    result.filesTouched = [...files]
    return result
  }
}
