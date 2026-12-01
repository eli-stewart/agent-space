import { describe, it, expect } from 'vitest'
import { resolveTarget } from './herd-control-resolver'
import { makeSession as session } from '../../shared/session-fixture'

describe('resolveTarget', () => {
  it('matches by app id', () => {
    const sessions = [session({ id: 'a' }), session({ id: 'b' })]
    const r = resolveTarget(sessions, 'b')
    expect(r.kind).toBe('found')
    expect(r.kind === 'found' && r.session.id).toBe('b')
  })

  it('matches by claudeSessionId', () => {
    const sessions = [session({ id: 'a', claudeSessionId: 'claude-xyz' })]
    const r = resolveTarget(sessions, 'claude-xyz')
    expect(r.kind === 'found' && r.session.id).toBe('a')
  })

  it('matches by unique name', () => {
    const sessions = [session({ id: 'a', name: 'benchmarker' })]
    const r = resolveTarget(sessions, 'benchmarker')
    expect(r.kind === 'found' && r.session.id).toBe('a')
  })

  it('returns ambiguous with all candidates for a duplicated name', () => {
    const sessions = [session({ id: 'a', name: 'dup' }), session({ id: 'b', name: 'dup' })]
    const r = resolveTarget(sessions, 'dup')
    expect(r.kind).toBe('ambiguous')
    expect(r.kind === 'ambiguous' && r.candidates.map((c) => c.id)).toEqual(['a', 'b'])
  })

  it('returns not_found when nothing matches', () => {
    const r = resolveTarget([session({ id: 'a' })], 'missing')
    expect(r.kind).toBe('not_found')
  })

  it('id precedence beats a colliding name', () => {
    // target 'a' is session 1's id AND session 2's name; id wins.
    const sessions = [session({ id: 'a', name: 'one' }), session({ id: 'b', name: 'a' })]
    const r = resolveTarget(sessions, 'a')
    expect(r.kind === 'found' && r.session.id).toBe('a')
  })
})
