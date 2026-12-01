import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type {
  AgentKind,
  AgentProfile,
  AgentProfileInfo,
  AgentProfilesState
} from '../../shared/agents'
import {
  AGENT_API_KEY_ENV,
  AGENT_AUTH_ISOLATION,
  AGENT_AUTH_MODE,
  isAgentKind
} from '../../shared/agents'
import { getAdapter } from './agents'
import { CLAUDE_DEFAULT_CONFIG_DIR } from './agents/claude'
import { CODEX_DEFAULT_HOME } from './agents/codex'
import { CURSOR_DEFAULT_DATA_DIR } from './agents/cursor'
import { expandHome } from './agents/shared'
import { log } from './logger'

/**
 * Where new (non-default) profile config dirs are created. Overridable so tests
 * can point account creation at a temp dir instead of the real home, and so a
 * user can keep account dirs somewhere else.
 */
export const DEFAULT_PROFILE_ROOT = '~/.agent-space-profiles'

export function profileRoot(): string {
  return process.env.AGENTSPACE_PROFILE_ROOT || DEFAULT_PROFILE_ROOT
}

/**
 * The profiles that exist before the user adds anything, pointing at the dirs
 * each CLI already uses. Seeding this way means every pre-existing session keeps
 * working unchanged after the upgrade.
 */
export function defaultState(): AgentProfilesState {
  return {
    profiles: [
      {
        id: 'claude-default',
        kind: 'claude',
        label: 'Claude (default)',
        configDir: CLAUDE_DEFAULT_CONFIG_DIR
      },
      { id: 'codex-default', kind: 'codex', label: 'Codex', configDir: CODEX_DEFAULT_HOME },
      {
        id: 'cursor-default',
        kind: 'cursor',
        label: 'Cursor',
        dataDir: CURSOR_DEFAULT_DATA_DIR
      },
      { id: 'antigravity-default', kind: 'antigravity', label: 'Antigravity' }
    ],
    defaults: {
      claude: 'claude-default',
      codex: 'codex-default',
      cursor: 'cursor-default',
      antigravity: 'antigravity-default'
    }
  }
}

function slugify(label: string): string {
  return (
    label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32) || 'profile'
  )
}

/**
 * Profiles (accounts) for every agent, persisted as JSON next to the session DB.
 *
 * Deliberately holds no secrets: `config-dir` agents keep their own credentials
 * inside the dir we point them at, and `api-key` agents reference an env var
 * name whose value is read from the ambient environment at spawn time.
 */
export class AgentProfileStore {
  private state: AgentProfilesState

  constructor(private filePath: string) {
    this.state = this.load()
  }

  /**
   * Seed the built-in accounts only when there is no usable file — a first run or
   * a corrupt one. A file that parses is taken at face value, even if it lists no
   * accounts, so removing one (or all) of them sticks instead of being undone at
   * the next launch.
   *
   * An agent with no account is still launchable: resolve() falls back to the
   * built-in default, and the accounts modal offers "Add account".
   */
  private load(): AgentProfilesState {
    let raw: AgentProfilesState
    try {
      raw = JSON.parse(fs.readFileSync(this.filePath, 'utf-8')) as AgentProfilesState
    } catch {
      return defaultState()
    }
    if (!Array.isArray(raw.profiles)) return defaultState()
    return {
      profiles: raw.profiles.filter((p) => p && typeof p.id === 'string' && isAgentKind(p.kind)),
      defaults: { ...(raw.defaults ?? {}) }
    }
  }

  private persist(): void {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true })
      fs.writeFileSync(this.filePath, `${JSON.stringify(this.state, null, 2)}\n`, 'utf-8')
    } catch (error) {
      log.warn('Failed to persist agent profiles', { error: String(error) })
    }
  }

  list(): AgentProfile[] {
    return [...this.state.profiles]
  }

  listForKind(kind: AgentKind): AgentProfile[] {
    return this.state.profiles.filter((p) => p.kind === kind)
  }

  get(id: string): AgentProfile | null {
    return this.state.profiles.find((p) => p.id === id) ?? null
  }

  /**
   * Resolve the profile a session should run under. Falls back to the kind's
   * default and then to any profile of that kind, so a session whose profile was
   * deleted still launches instead of failing.
   */
  resolve(kind: AgentKind, profileId?: string | null): AgentProfile {
    if (profileId) {
      const exact = this.get(profileId)
      if (exact && exact.kind === kind) return exact
    }
    const defaultId = this.state.defaults[kind]
    if (defaultId) {
      const preferred = this.get(defaultId)
      if (preferred && preferred.kind === kind) return preferred
    }
    const anyOfKind = this.listForKind(kind)[0]
    if (anyOfKind) return anyOfKind
    const seeded = defaultState().profiles.find((p) => p.kind === kind)
    if (!seeded) throw new Error(`No profile available for agent ${kind}`)
    return seeded
  }

  getDefaultId(kind: AgentKind): string | undefined {
    return this.state.defaults[kind]
  }

  setDefault(kind: AgentKind, profileId: string): void {
    const profile = this.get(profileId)
    if (!profile || profile.kind !== kind) return
    this.state.defaults[kind] = profileId
    this.persist()
  }

  /**
   * Create a new account slot. For config-dir agents this materialises a fresh
   * empty dir — the user then logs in through the app, and the CLI writes its own
   * credentials there.
   */
  add(input: { kind: AgentKind; label: string; apiKeyEnv?: string }): AgentProfile {
    const base = `${input.kind}-${slugify(input.label)}`
    let id = base
    let n = 2
    while (this.get(id)) id = `${base}-${n++}`

    const profile: AgentProfile = { id, kind: input.kind, label: input.label.trim() || id }
    const dir = path.posix.join(profileRoot(), id)

    if (AGENT_AUTH_MODE[input.kind] === 'config-dir') {
      profile.configDir = dir
    } else {
      profile.dataDir = dir
    }

    // An env-supplied key is optional for Codex (it overrides the shared keychain
    // credential that CODEX_HOME cannot separate) and the only real switch for
    // Cursor. Only the var NAME is stored — never its value.
    const keyEnv =
      input.apiKeyEnv?.trim() ||
      (AGENT_AUTH_ISOLATION[input.kind] === 'key-only' ? AGENT_API_KEY_ENV[input.kind] : undefined)
    if (keyEnv) profile.apiKeyEnv = keyEnv

    try {
      fs.mkdirSync(expandHome(dir), { recursive: true, mode: 0o700 })
    } catch (error) {
      log.warn('Failed to create profile dir', { id, error: String(error) })
    }

    this.state.profiles.push(profile)
    if (!this.state.defaults[input.kind]) this.state.defaults[input.kind] = id
    this.persist()
    log.info('Agent profile added', { id, kind: input.kind })
    return profile
  }

  /**
   * Forget a profile. The config dir is left on disk on purpose — deleting it
   * would destroy the login and that account's transcripts, which is not
   * something a "remove from list" action should do silently.
   */
  remove(id: string): void {
    const profile = this.get(id)
    if (!profile) return
    this.state.profiles = this.state.profiles.filter((p) => p.id !== id)
    if (this.state.defaults[profile.kind] === id) {
      const next = this.listForKind(profile.kind)[0]
      if (next) this.state.defaults[profile.kind] = next.id
      else delete this.state.defaults[profile.kind]
    }
    this.persist()
    log.info('Agent profile removed', { id, configDirKept: profile.configDir ?? profile.dataDir })
  }

  rename(id: string, label: string): void {
    const profile = this.get(id)
    if (!profile) return
    profile.label = label.trim() || profile.label
    this.persist()
  }

  /**
   * Point an account at a specific directory. Lets an existing login be adopted
   * (e.g. a second Claude config that already exists elsewhere) instead of only
   * ever creating empty dirs under the profile root.
   */
  setDir(id: string, dir: string): void {
    const profile = this.get(id)
    if (!profile || !dir.trim()) return
    const target = dir.trim()
    if (AGENT_AUTH_MODE[profile.kind] === 'config-dir') profile.configDir = target
    else profile.dataDir = target
    try {
      fs.mkdirSync(expandHome(target), { recursive: true, mode: 0o700 })
    } catch (error) {
      log.warn('Failed to create profile dir', { id, error: String(error) })
    }
    this.persist()
    log.info('Agent profile dir set', { id, dir: target })
  }

  /** Profiles decorated with live auth + install state for the UI. */
  info(): AgentProfileInfo[] {
    return this.state.profiles.map((profile) => {
      const adapter = getAdapter(profile.kind)
      const binaryPath = adapter.resolveBinary()
      return {
        ...profile,
        authStatus: adapter.authStatus(profile),
        identity: adapter.identity?.(profile) ?? null,
        binaryPath,
        installHint: binaryPath ? null : adapter.installHint
      }
    })
  }

  /** Absolute path of a profile's dir, for display. */
  static resolvedDir(profile: AgentProfile): string {
    const dir = profile.configDir ?? profile.dataDir
    return dir ? expandHome(dir) : os.homedir()
  }
}
