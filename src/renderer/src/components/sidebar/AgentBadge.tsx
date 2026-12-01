import type { AgentKind } from '../../../../shared/agents'
import { AGENT_LABELS } from '../../../../shared/agents'
import { tokens } from '../../lib/design-tokens'

interface AgentBadgeProps {
  agentKind: AgentKind
  /** Account label, shown when more than one account exists for the agent. */
  profileLabel?: string | null
  model?: string | null
  compact?: boolean
}

/**
 * Which agent + account a session runs under. Load-bearing rather than
 * decorative: with two Claude logins in play, the account is the only thing
 * distinguishing two otherwise identical sessions.
 */
export function AgentBadge({
  agentKind,
  profileLabel,
  model,
  compact
}: AgentBadgeProps): React.ReactElement {
  const color = tokens.agent[agentKind]
  const parts = [compact ? AGENT_LABELS[agentKind].slice(0, 2) : AGENT_LABELS[agentKind]]
  if (profileLabel) parts.push(profileLabel)
  if (model && !compact) parts.push(model)

  return (
    <span
      data-testid={`agent-badge-${agentKind}`}
      title={
        `Agent: ${AGENT_LABELS[agentKind]}` +
        (profileLabel ? `\nAccount: ${profileLabel}` : '') +
        (model ? `\nModel: ${model}` : '')
      }
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 3,
        flexShrink: 0,
        padding: '0 5px',
        height: 14,
        borderRadius: 3,
        background: `${color}22`,
        border: `1px solid ${color}66`,
        color,
        fontSize: 9,
        fontFamily: tokens.font.ui,
        letterSpacing: 0.2,
        lineHeight: '14px',
        textTransform: 'uppercase',
        maxWidth: 150,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap'
      }}
    >
      {parts.join(' · ')}
    </span>
  )
}
