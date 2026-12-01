import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { AgentProfile } from '../../shared/agents'
import { codexAdapter } from './agents/codex'
import {
  claimSessionId,
  detectSessionId,
  findNewSessionId,
  resetClaims,
  snapshotTranscripts
} from './session-id-detector'

let tmp: string
let dayDir: string

const profile = (): AgentProfile => ({
  id: 'codex-x',
  kind: 'codex',
  label: 'X',
  configDir: tmp
})

function writeRollout(uuid: string): string {
  const name = `rollout-2026-07-29T00-00-00-${uuid}.jsonl`
  fs.mkdirSync(dayDir, { recursive: true })
  fs.writeFileSync(path.join(dayDir, name), '')
  return `2026/07/29/${name}`
}

const UUID_A = 'aaaaaaaa-1111-2222-3333-444444444444'
const UUID_B = 'bbbbbbbb-1111-2222-3333-444444444444'

beforeEach(() => {
  resetClaims()
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-detect-'))
  dayDir = path.join(tmp, 'sessions', '2026', '07', '29')
})

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
})

describe('findNewSessionId', () => {
  it('finds a transcript that is not in the pre-spawn snapshot', () => {
    writeRollout(UUID_A)
    const snapshot = snapshotTranscripts(codexAdapter, profile(), '/repo')
    writeRollout(UUID_B)

    expect(findNewSessionId(codexAdapter, profile(), '/repo', snapshot)).toBe(UUID_B)
  })

  it('returns null when nothing new appeared', () => {
    writeRollout(UUID_A)
    const snapshot = snapshotTranscripts(codexAdapter, profile(), '/repo')
    expect(findNewSessionId(codexAdapter, profile(), '/repo', snapshot)).toBeNull()
  })

  it('skips an id already claimed by a concurrent spawn', () => {
    const snapshot = snapshotTranscripts(codexAdapter, profile(), '/repo')
    writeRollout(UUID_A)
    // Another launch in the same cwd got there first.
    claimSessionId('codex', UUID_A)
    expect(findNewSessionId(codexAdapter, profile(), '/repo', snapshot)).toBeNull()
  })

  it('does not let a claim on one agent block the same id on another', () => {
    // Ids are only unique per agent; a cross-agent collision must not hide a file.
    const snapshot = snapshotTranscripts(codexAdapter, profile(), '/repo')
    writeRollout(UUID_A)
    claimSessionId('claude', UUID_A)
    expect(findNewSessionId(codexAdapter, profile(), '/repo', snapshot)).toBe(UUID_A)
  })

  it('handles a transcript root that does not exist yet', () => {
    // Codex creates sessions/YYYY/MM/DD lazily, so the root can be absent at spawn.
    expect(snapshotTranscripts(codexAdapter, profile(), '/repo').size).toBe(0)
    expect(findNewSessionId(codexAdapter, profile(), '/repo', new Set())).toBeNull()
  })
})

describe('detectSessionId', () => {
  it('polls until the transcript appears, then claims it', async () => {
    const snapshot = snapshotTranscripts(codexAdapter, profile(), '/repo')
    setTimeout(() => writeRollout(UUID_A), 30)

    const detected = await detectSessionId(codexAdapter, profile(), '/repo', snapshot, {
      intervalMs: 10,
      maxWaitMs: 3000
    })
    expect(detected).toBe(UUID_A)

    // The claim must stick, or a second concurrent spawn would take the same file.
    expect(findNewSessionId(codexAdapter, profile(), '/repo', snapshot)).toBeNull()
  })

  /**
   * Regression for a bug found only by driving the real CLI: an interactive Codex
   * session writes NO rollout until the user's first message. A fixed post-spawn
   * window therefore expired long before the file existed, leaving the session
   * permanently unresumable. Detection must keep watching while the PTY lives.
   */
  it('keeps watching well past any fixed startup window', async () => {
    const snapshot = snapshotTranscripts(codexAdapter, profile(), '/repo')
    let polls = 0
    // Appears only after many intervals, mimicking a user who types minutes later.
    setTimeout(() => writeRollout(UUID_A), 250)

    const detected = await detectSessionId(codexAdapter, profile(), '/repo', snapshot, {
      intervalMs: 10,
      maxWaitMs: 5000,
      shouldContinue: () => {
        polls++
        return true
      }
    })
    expect(detected).toBe(UUID_A)
    expect(polls).toBeGreaterThan(10)
  })

  it('stops as soon as the session is gone', async () => {
    let alive = true
    setTimeout(() => {
      alive = false
    }, 40)

    const detected = await detectSessionId(codexAdapter, profile(), '/repo', new Set(), {
      intervalMs: 10,
      maxWaitMs: 60_000,
      shouldContinue: () => alive
    })
    // No transcript was ever written, and it must not hang for the full ceiling.
    expect(detected).toBeNull()
  })

  it('still catches a transcript flushed as the agent exited', async () => {
    let alive = true
    // The agent writes its transcript on the way out, then the PTY is reaped.
    setTimeout(() => {
      writeRollout(UUID_B)
      alive = false
    }, 40)

    const detected = await detectSessionId(codexAdapter, profile(), '/repo', new Set(), {
      intervalMs: 200,
      maxWaitMs: 60_000,
      shouldContinue: () => alive
    })
    expect(detected).toBe(UUID_B)
  })

  it('respects the backstop ceiling rather than hanging forever', async () => {
    const detected = await detectSessionId(codexAdapter, profile(), '/repo', new Set(), {
      intervalMs: 5,
      maxWaitMs: 40
    })
    expect(detected).toBeNull()
  })
})
