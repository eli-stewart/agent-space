import type { AgentKind } from '../../../shared/agents'
import { AGENT_KINDS } from '../../../shared/agents'
import type { AgentAdapter } from './types'
import { claudeAdapter } from './claude'
import { codexAdapter } from './codex'
import { cursorAdapter } from './cursor'
import { antigravityAdapter } from './antigravity'

const ADAPTERS: Record<AgentKind, AgentAdapter> = {
  claude: claudeAdapter,
  codex: codexAdapter,
  cursor: cursorAdapter,
  antigravity: antigravityAdapter
}

export function getAdapter(kind: AgentKind): AgentAdapter {
  const adapter = ADAPTERS[kind]
  if (!adapter) throw new Error(`Unknown agent kind: ${kind}`)
  return adapter
}

export function allAdapters(): AgentAdapter[] {
  return AGENT_KINDS.map((kind) => ADAPTERS[kind])
}

export type { AgentAdapter, LaunchOptions, LaunchSpec, TranscriptSnapshot } from './types'
export { claudeAdapter, codexAdapter, cursorAdapter, antigravityAdapter }
