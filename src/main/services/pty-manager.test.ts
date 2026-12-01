import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { PtyManager } from './pty-manager'

/**
 * submitText() is exercised by reaching into the private `ptys` map with a fake
 * pty that records writes. This keeps the test hermetic (no real shell, no
 * timing races) while still asserting the exact byte sequence and split-write
 * behaviour that Claude Code's Ink TUI requires.
 */
interface FakePty {
  writes: string[]
}

function injectFakePty(mgr: PtyManager, sessionId: string): FakePty {
  const fake: FakePty = { writes: [] }
  const managed = {
    process: { write: (d: string) => fake.writes.push(d) },
    sessionId,
    outputBuffer: '',
    replayBuffer: '',
    lastOutputTime: 0,
    flushTimer: null
  }
  // @ts-expect-error reaching into private map for a hermetic unit test
  mgr.ptys.set(sessionId, managed)
  return fake
}

describe('PtyManager.submitText', () => {
  let mgr: PtyManager

  beforeEach(() => {
    vi.useFakeTimers()
    mgr = new PtyManager(
      () => {},
      () => {}
    )
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('returns false for an unknown session and writes nothing', () => {
    expect(mgr.submitText('nope', 'hello')).toBe(false)
  })

  it('single-line: writes raw text, then a separate \\r after the delay', () => {
    const fake = injectFakePty(mgr, 's1')
    expect(mgr.submitText('s1', 'echo hi')).toBe(true)
    expect(fake.writes).toEqual(['echo hi'])
    vi.advanceTimersByTime(100)
    expect(fake.writes).toEqual(['echo hi', '\r'])
  })

  it('multi-line: wraps in bracketed paste, then submits with a separate \\r', () => {
    const fake = injectFakePty(mgr, 's1')
    mgr.submitText('s1', 'line one\nline two')
    expect(fake.writes[0]).toBe('\x1b[200~line one\nline two\x1b[201~')
    vi.advanceTimersByTime(100)
    expect(fake.writes[1]).toBe('\r')
  })

  it('strips a single trailing newline before deciding single vs multi line', () => {
    const fake = injectFakePty(mgr, 's1')
    mgr.submitText('s1', 'echo hi\n')
    expect(fake.writes[0]).toBe('echo hi') // treated as single-line, no bracket wrap
  })

  it('does not throw if the pty disappears before the submitting \\r fires', () => {
    injectFakePty(mgr, 's1')
    mgr.submitText('s1', 'echo hi')
    // @ts-expect-error private map
    mgr.ptys.delete('s1')
    expect(() => vi.advanceTimersByTime(100)).not.toThrow()
  })
})

/**
 * waitForReady decides when it is safe to type a handoff brief into a live TUI.
 *
 * The stakes are asymmetric and were learned the hard way: a real Codex session
 * shows "Do you trust the contents of this directory? 1. Yes, continue 2. No,
 * quit" the first time it opens a directory, and injecting there selected
 * "No, quit" — the session exited before receiving any work. Waiting too long only
 * delays a handoff; injecting too early destroys the session.
 */
describe('PtyManager.waitForReady', () => {
  let mgr: PtyManager

  beforeEach(() => {
    mgr = new PtyManager(
      () => {},
      () => {}
    )
  })

  interface Seeded {
    setPrompt: (at: number | null) => void
  }

  /** Seed a fake pty that has produced output and gone quiet. */
  function seed(sessionId: string, promptSeenAt: number | null = null): Seeded {
    const managed = {
      process: { write: () => {} },
      sessionId,
      outputBuffer: '',
      replayBuffer: 'Welcome\n> ',
      lastOutputTime: Date.now() - 10_000, // long since quiet
      flushTimer: null,
      promptSeenAt
    }
    // @ts-expect-error reaching into the private map for a hermetic unit test
    mgr.ptys.set(sessionId, managed)
    return { setPrompt: (at) => (managed.promptSeenAt = at) }
  }

  /** The pattern matcher, exercised directly so the regex list stays covered. */
  function matches(output: string): boolean {
    // @ts-expect-error private by design; tested here rather than via a real TUI
    return mgr.looksInteractive(output)
  }

  it('is ready for an idle composer', async () => {
    seed('s')
    await expect(
      mgr.waitForReady('s', { minWaitMs: 0, quietMs: 0, timeoutMs: 2000 })
    ).resolves.toBe(true)
  })

  it('refuses to inject while a prompt is latched', async () => {
    seed('s', Date.now())
    await expect(mgr.waitForReady('s', { minWaitMs: 0, quietMs: 0, timeoutMs: 500 })).resolves.toBe(
      false
    )
  })

  it('becomes ready once the prompt is cleared', async () => {
    const handle = seed('s', Date.now())
    const ready = mgr.waitForReady('s', { minWaitMs: 0, quietMs: 0, timeoutMs: 5000, pollMs: 20 })
    setTimeout(() => handle.setPrompt(null), 60)
    await expect(ready).resolves.toBe(true)
  })

  it('treats writing input as answering the prompt', () => {
    seed('s', Date.now())
    expect(mgr.isAwaitingInput('s')).toBe(true)
    // Answering is exactly what dismisses these dialogs.
    mgr.write('s', '1\r')
    expect(mgr.isAwaitingInput('s')).toBe(false)
  })

  it('honours the minimum settle time before declaring readiness', async () => {
    seed('s')
    const started = Date.now()
    await mgr.waitForReady('s', { minWaitMs: 300, quietMs: 0, timeoutMs: 5000, pollMs: 20 })
    // Codex exits if typed at ~0.8s, so the floor must actually be waited out.
    expect(Date.now() - started).toBeGreaterThanOrEqual(300)
  })

  it('reports not-ready when the pty is gone', async () => {
    await expect(mgr.waitForReady('missing', { timeoutMs: 200 })).resolves.toBe(false)
  })

  it('never falls back to injecting after a timeout', async () => {
    // An earlier version returned `sawOutput` on timeout, which meant "inject
    // anyway" — exactly the path that killed a session.
    seed('s', Date.now())
    await expect(
      mgr.waitForReady('s', { minWaitMs: 0, quietMs: 0, timeoutMs: 300, pollMs: 20 })
    ).resolves.toBe(false)
  })

  describe('interactive prompt detection', () => {
    it('matches a directory-trust prompt despite per-word cursor positioning', () => {
      // Verbatim shape from a real Codex session: the TUI positions each word, so
      // once escapes are stripped the words run together and space-bearing
      // patterns silently fail.
      expect(
        matches(
          '\x1b[2J\x1b[HYou are in /tmp/repo\x1b[3;1HDo\x1b[3;4Hyou\x1b[3;8Htrust\x1b[3;14Hthe' +
            '\x1b[3;18Hcontents\x1b[3;27Hof\x1b[3;30Hthis\x1b[3;35Hdirectory?'
        )
      ).toBe(true)
    })

    it('matches sign-in flows', () => {
      expect(matches('Finish signing in via your browser')).toBe(true)
      expect(matches('Select login method')).toBe(true)
    })

    it('does not match ordinary TUI chrome', () => {
      // Regression: "press esc to go back" is on Codex's normal composer, and
      // matching it latched every session as blocked, stalling handoffs forever.
      expect(matches('Ctrl+R to save  Press esc to go back')).toBe(false)
      expect(matches('esc to interrupt  ? for shortcuts')).toBe(false)
    })

    it('matches yes/no confirmations', () => {
      expect(matches('Overwrite the file? (y/n)')).toBe(true)
      expect(matches('Continue? [y/N]')).toBe(true)
    })

    it('does not match an ordinary composer', () => {
      expect(matches('Welcome to Codex\n> ')).toBe(false)
      expect(matches('assistant: done, the tests pass now.')).toBe(false)
    })
  })
})
