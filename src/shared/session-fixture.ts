import type { Session } from './types'

/**
 * Test-only factory for a complete Session row.
 *
 * Lives in shared/ because both the main and renderer tsconfigs include it, and
 * exists so that adding a field to Session means updating one default rather than
 * every test that constructs a session literal.
 */
export function makeSession(overrides: Partial<Session> = {}): Session {
  // Either name for the conversation id may be supplied; the two are always the
  // same value on a real row, so normalize rather than let them drift in tests.
  const agentSessionId = overrides.agentSessionId ?? overrides.claudeSessionId ?? null
  return {
    id: 'test-id',
    name: null,
    cwd: '/home/user/project',
    status: 'idle',
    pid: null,
    createdAt: '2025-01-01T00:00:00Z',
    updatedAt: '2025-01-01T00:00:00Z',
    lastOutputPreview: null,
    lockedBy: null,
    remoteHost: null,
    agentKind: 'claude',
    profileId: null,
    model: null,
    originSessionId: null,
    originAgentKind: null,
    handoffPath: null,
    dangerousMode: false,
    ...overrides,
    agentSessionId,
    claudeSessionId: agentSessionId
  }
}
