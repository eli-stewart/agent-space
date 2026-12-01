import type { AgentKind } from './agents'

// Session status
export type SessionStatus = 'running' | 'waiting' | 'idle'

// Commander Pattern
export type CommanderMode = 'off' | 'deep' | 'commander'

export interface CommanderNotification {
  id: string
  sessionId: string
  sessionName: string
  type: 'completed' | 'needs-attention'
  timestamp: number
}

// Session model (shared between main and renderer)
export interface Session {
  id: string
  name: string | null
  cwd: string
  status: SessionStatus
  pid: number | null
  createdAt: string
  updatedAt: string
  lastOutputPreview: string | null
  /**
   * The agent-side conversation id used to resume (claude --resume,
   * codex resume, cursor-agent --resume).
   */
  agentSessionId: string | null
  /**
   * @deprecated Same value as `agentSessionId`. Retained because
   * herd-control-server serves whole session rows over HTTP to external callers
   * (the Slack loop), and renaming the field would break them.
   */
  claudeSessionId: string | null
  lockedBy: string | null // Instance ID that owns the PTY (advisory lock)
  remoteHost?: string | null // SSH target (e.g. dev@1.2.3.4) for remote tmux sessions; null/absent = local
  agentKind: AgentKind
  profileId: string | null // Account this session runs under
  model: string | null // null = the agent's own default
  originSessionId: string | null // Session this was forked from, if any
  originAgentKind: AgentKind | null
  handoffPath: string | null // Brief written for a forked session
  /**
   * Whether this session runs with the agent's approval prompts bypassed (⚡).
   * Persisted, so it survives reopening the session, forking it, and restarting
   * the app — it is a property of the session, not of the current window.
   */
  dangerousMode: boolean
}

// IPC channel payloads
export interface TerminalCreatePayload {
  sessionId: string
  cwd: string
  cols: number
  rows: number
  resumeSessionId?: string // Agent-side conversation id to reopen
  dangerousMode?: boolean // Bypass the agent's approval prompts
  remoteHost?: string | null // If set, run the agent on this SSH host inside a persistent tmux session
  agentKind?: AgentKind // Defaults to the session row's kind
  profileId?: string | null
  model?: string | null
  /** Prompt to inject once the agent's TUI is ready (used by handoffs). */
  injectPrompt?: string
}

export interface TerminalInputPayload {
  sessionId: string
  data: string
}

export interface TerminalResizePayload {
  sessionId: string
  cols: number
  rows: number
}

export interface TerminalOutputPayload {
  sessionId: string
  data: string
}

/** Create a new session that continues an existing one under another agent. */
export interface ForkSessionPayload {
  sourceSessionId: string
  agentKind: AgentKind
  profileId?: string | null
  model?: string | null
  dangerousMode?: boolean
}

export interface ForkSessionResult {
  session: Session
  handoffPath: string | null
  /** Set when the source transcript existed but couldn't be read. */
  warning: string | null
}

// Search payload
export interface SearchPayload {
  text: string
  dirFilter: string | null
}

// Grid layout (auto-selected based on session count)
export type GridCount = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10

export interface GridLayout {
  gridTemplateRows: string
  gridTemplateColumns: string
  areas: string[][]
}
