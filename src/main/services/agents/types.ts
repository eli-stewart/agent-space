import type {
  AgentKind,
  AgentProfile,
  NormalizedTranscript,
  ProfileAuthStatus
} from '../../../shared/agents'

/**
 * A fully resolved spawn recipe. PtyManager consumes this verbatim — it does no
 * agent-specific arg building of its own.
 */
export interface LaunchSpec {
  command: string
  args: string[]
  /**
   * Env overlay applied on top of the base process env. An explicit `undefined`
   * value means "delete this variable" (used for CLAUDECODE).
   */
  env: Record<string, string | undefined>
}

export interface LaunchOptions {
  profile: AgentProfile
  cwd: string
  /** Existing agent-side conversation id to reopen. */
  resumeSessionId?: string
  /**
   * Agent-side conversation id to force for a brand new session. Only honoured
   * by agents with `supportsPreassignedSessionId`.
   */
  newSessionId?: string
  /** Bypass the agent's approval prompts (the ⚡ toggle). */
  dangerousMode?: boolean
  model?: string
}

/**
 * Snapshot of transcript files that existed before a spawn, so a post-hoc
 * detector can identify the one file the new process created. Relative paths
 * from the transcript root, so nesting depth doesn't matter.
 */
export type TranscriptSnapshot = Set<string>

export interface AgentAdapter {
  kind: AgentKind
  displayName: string
  /** Command to install the CLI, shown when the binary is missing. */
  installHint: string
  /** Absolute path to the binary, or null when not installed. */
  resolveBinary(): string | null
  /**
   * True when the agent accepts a caller-chosen conversation id at spawn time.
   * Claude does (`--session-id`), which is why it needs no detection at all.
   * Codex and Cursor do not, so their ids must be detected after spawn.
   */
  supportsPreassignedSessionId: boolean
  /** Model aliases offered in the picker. Free-text is always allowed too. */
  defaultModels: string[]
  /**
   * Minimum time to wait after spawn before typing into this agent's TUI.
   *
   * A quiet-output heuristic alone is not enough: these TUIs paint a splash, then
   * pause while they initialise, and that pause reads as "ready". Injecting during
   * it is not merely ignored — a real Codex session exited (cleanly, code 0) about
   * a second after text arrived 0.8s post-spawn. So each agent declares a floor.
   */
  readyFloorMs: number
  /** Keys that abort the running turn. Set when a turn outlives the TUI process. */
  interruptKeys?: string
  /** True when the transcript shows a turn that started and has not finished. */
  turnInFlight?(file: string): boolean
  buildLaunch(options: LaunchOptions): LaunchSpec
  /** Command that logs this profile in, run interactively in a real PTY. */
  buildLoginLaunch(profile: AgentProfile, cwd: string): LaunchSpec
  authStatus(profile: AgentProfile): ProfileAuthStatus
  /**
   * Who this account is signed in as, when the CLI exposes it cheaply and without
   * touching secrets. Shown in the accounts list, because "Work" vs "Personal" is
   * a label the user chose — the actual email is what removes doubt about which
   * account a session will bill and act as.
   */
  identity?(profile: AgentProfile): string | null
  /** Root directory holding this profile's transcripts. */
  transcriptRoot(profile: AgentProfile, cwd?: string): string
  /** Relative transcript paths under the root, for snapshot/detect. */
  snapshotTranscripts(profile: AgentProfile, cwd: string): TranscriptSnapshot
  /** Locate the transcript file backing a conversation id. */
  findTranscript(profile: AgentProfile, agentSessionId: string, cwd: string): string | null
  /** Map a newly-appeared transcript path to its conversation id. */
  sessionIdFromTranscriptPath(relPath: string): string | null
  /**
   * Full parse, for building a handoff brief. May read a lot of the file, so never
   * call it in a loop over a whole history — use readTranscriptMeta instead.
   */
  readTranscript(file: string): NormalizedTranscript
  /**
   * Cheap, bounded read of just the identifying bits, for indexing and previews.
   * Must stay O(head of file) no matter how large the transcript is.
   */
  readTranscriptMeta(file: string): TranscriptMeta
}

export interface TranscriptMeta {
  cwd: string | null
  firstUserMessage: string | null
}
