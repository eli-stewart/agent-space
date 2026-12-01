/**
 * Agent kinds Agent Space can drive. Everything else in the app treats these
 * uniformly — per-agent behaviour lives behind the adapters in
 * src/main/services/agents/, never in branching at the call sites.
 */
export type AgentKind = 'claude' | 'codex' | 'cursor' | 'antigravity'

export const AGENT_KINDS: readonly AgentKind[] = [
  'claude',
  'codex',
  'cursor',
  'antigravity'
] as const

export function isAgentKind(value: unknown): value is AgentKind {
  return typeof value === 'string' && (AGENT_KINDS as readonly string[]).includes(value)
}

/** Fallback for rows written before agent_kind existed. */
export const DEFAULT_AGENT_KIND: AgentKind = 'claude'

export const AGENT_LABELS: Record<AgentKind, string> = {
  claude: 'Claude',
  codex: 'Codex',
  cursor: 'Cursor',
  antigravity: 'Antigravity'
}

/**
 * How an account is isolated for each agent.
 *
 * `config-dir`: the agent reads state from a directory we point it at.
 * `api-key`: a profile supplies a credential via an env var instead.
 *
 * Both mechanisms can apply to the same agent — see AGENT_AUTH_ISOLATION for
 * whether the config dir alone actually separates *credentials*.
 */
export type ProfileAuthMode = 'config-dir' | 'api-key'

export const AGENT_AUTH_MODE: Record<AgentKind, ProfileAuthMode> = {
  claude: 'config-dir',
  codex: 'config-dir',
  cursor: 'api-key',
  antigravity: 'api-key'
}

/**
 * How completely a profile separates credentials. All three were tested against
 * the installed CLIs rather than assumed, and they differ:
 *
 * - claude: `complete`. Running `claude -p` with CLAUDE_CONFIG_DIR pointed at an
 *   empty dir reports "Not logged in · Please run /login". It does not fall back
 *   to the shared keychain entry, so two profiles are two real logins.
 *
 * - codex: `complete`. CODEX_HOME relocates config, sessions/ and credentials
 *   (auth.json). An empty CODEX_HOME opens the interactive TUI on its browser
 *   sign-in flow, and `codex exec` there fails with
 *   "401 Unauthorized: Missing bearer or basic authentication in header".
 *   A CODEX_API_KEY env var is supported as an alternative but is not required.
 *
 * - cursor: `key-only`. On macOS the CLI builds its auth.json path from homedir()
 *   directly, so CURSOR_DATA_DIR never relocates credentials. Its auth precedence
 *   is auth-token > api-key > login, so an env key is the only way to switch.
 */
export type AuthIsolation = 'complete' | 'partial' | 'key-only'

export const AGENT_AUTH_ISOLATION: Record<AgentKind, AuthIsolation> = {
  claude: 'complete',
  codex: 'complete',
  cursor: 'key-only',
  antigravity: 'key-only'
}

/** Env var that overrides an agent's stored login, when it supports one. */
export const AGENT_API_KEY_ENV: Partial<Record<AgentKind, string>> = {
  codex: 'CODEX_API_KEY',
  cursor: 'CURSOR_API_KEY',
  antigravity: 'GEMINI_API_KEY'
}

export const AGENT_AUTH_NOTE: Record<AgentKind, string | null> = {
  claude: null,
  codex: null,
  cursor:
    'Cursor keeps its login in the macOS keychain, so every Cursor account here shares one signed-in identity. Set a CURSOR_API_KEY env var on an account to actually switch.',
  antigravity:
    'Antigravity keeps its login in the macOS keychain, so every Antigravity account here shares one signed-in identity. Set a GEMINI_API_KEY env var on an account to bill the Gemini API instead.'
}

/** An account/login a session can run under. */
export interface AgentProfile {
  id: string
  kind: AgentKind
  label: string
  /** Config dir for `config-dir` agents (CLAUDE_CONFIG_DIR / CODEX_HOME). */
  configDir?: string
  /**
   * Env var name holding the credential for `api-key` agents. The value itself
   * is read from the ambient environment at spawn time and is never persisted
   * to the profiles file.
   */
  apiKeyEnv?: string
  /**
   * Optional data dir for Cursor (CURSOR_DATA_DIR) so chat state is separated
   * per profile even though auth cannot be.
   */
  dataDir?: string
}

/**
 * `expired` is only reported when a credential store says so unambiguously. Note
 * that an expired *access* token is normal and self-healing — the CLIs refresh it
 * — so this means the refresh path is dead and a human has to sign in again.
 *
 * `unknown` is used deliberately rather than optimistically: where credentials
 * live in the OS keychain, an on-disk file can be stale in either direction, and a
 * wrong "signed in" or "expired" is worse than admitting we cannot tell. The
 * reliable signal there is what the agent prints when a session runs, which is
 * surfaced per session as `awaitingInput`.
 */
export type ProfileAuthStatus = 'logged-in' | 'logged-out' | 'expired' | 'unknown'

export interface AgentProfileInfo extends AgentProfile {
  authStatus: ProfileAuthStatus
  /** Who the account is signed in as, when the CLI exposes it. */
  identity: string | null
  /** Absolute path to the resolved binary, or null when not installed. */
  binaryPath: string | null
  installHint: string | null
}

export interface AgentProfilesState {
  profiles: AgentProfile[]
  defaults: Partial<Record<AgentKind, string>>
}

/** A normalized message extracted from any agent's transcript. */
export interface NormalizedMessage {
  role: 'user' | 'assistant'
  text: string
  ts?: string
}

export interface NormalizedTranscript {
  agentSessionId: string | null
  cwd: string | null
  messages: NormalizedMessage[]
  filesTouched: string[]
  /**
   * Set when the transcript was located but could not be decoded. Callers
   * surface this instead of pretending the history was empty.
   */
  unreadableReason?: string
}
