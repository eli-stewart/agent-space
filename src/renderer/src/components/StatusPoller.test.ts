import { describe, it, expect } from 'vitest'
import { computeStatus } from './StatusPoller'

describe('computeStatus', () => {
  it('returns idle when not alive', () => {
    expect(computeStatus(Date.now(), false)).toBe('idle')
  })

  it('returns waiting when alive but lastOutputTime is null', () => {
    expect(computeStatus(null, true)).toBe('waiting')
  })

  it('returns running when output was < 2s ago', () => {
    const recent = Date.now() - 500
    expect(computeStatus(recent, true)).toBe('running')
  })

  it('returns waiting when output was 2-10s ago', () => {
    const fiveSecondsAgo = Date.now() - 5000
    expect(computeStatus(fiveSecondsAgo, true)).toBe('waiting')
  })

  it('returns waiting when alive but output was > 10s ago', () => {
    const longAgo = Date.now() - 15000
    expect(computeStatus(longAgo, true)).toBe('waiting')
  })
})
