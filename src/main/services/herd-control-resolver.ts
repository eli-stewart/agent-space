import type { Session } from '../../shared/types'

export type ResolveResult =
  | { kind: 'found'; session: Session }
  | { kind: 'not_found' }
  | { kind: 'ambiguous'; candidates: Session[] }

/**
 * Resolve a target string to exactly one session. Precedence:
 * app id (exact) → agent conversation id (exact) → name (exact, may be ambiguous).
 * Ids are unique by construction; only a name can match more than one session.
 *
 * The conversation-id match covers `agentSessionId` and its deprecated
 * `claudeSessionId` alias, so external callers that learned an id before the
 * multi-agent rename still resolve.
 */
export function resolveTarget(sessions: Session[], target: string): ResolveResult {
  const byId = sessions.find((s) => s.id === target)
  if (byId) return { kind: 'found', session: byId }

  const byAgentSession = sessions.find(
    (s) => s.agentSessionId === target || s.claudeSessionId === target
  )
  if (byAgentSession) return { kind: 'found', session: byAgentSession }

  const byName = sessions.filter((s) => s.name === target)
  if (byName.length === 1) return { kind: 'found', session: byName[0] }
  if (byName.length > 1) return { kind: 'ambiguous', candidates: byName }

  return { kind: 'not_found' }
}
