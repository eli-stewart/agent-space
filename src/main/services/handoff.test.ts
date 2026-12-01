import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { NormalizedTranscript } from '../../shared/agents'
import {
  DEFAULT_LIMITS,
  buildHandoffBrief,
  forkedName,
  handoffPrompt,
  writeHandoffBrief,
  type HandoffSource
} from './handoff'

let tmp: string

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-handoff-'))
})

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
})

const transcript = (over: Partial<NormalizedTranscript> = {}): NormalizedTranscript => ({
  agentSessionId: 'sess-1',
  cwd: '/repo',
  messages: [
    { role: 'user', text: 'fix the y-band regression' },
    { role: 'assistant', text: 'found it in scorer.py' }
  ],
  filesTouched: ['/repo/scorer.py'],
  ...over
})

const source = (over: Partial<HandoffSource> = {}): HandoffSource => ({
  agentKind: 'claude',
  model: 'opus',
  cwd: '/repo',
  name: 'y-band bug',
  transcript: transcript(),
  ...over
})

describe('buildHandoffBrief', () => {
  it('states the source agent, the task, and the files in play', () => {
    const { markdown, warning } = buildHandoffBrief(source())
    expect(warning).toBeNull()
    expect(markdown).toContain('Handoff brief from Claude')
    expect(markdown).toContain('fix the y-band regression')
    expect(markdown).toContain('/repo/scorer.py')
    expect(markdown).toContain('Working directory: `/repo`')
    expect(markdown).toContain('model: opus')
  })

  it('tells the receiving agent this is a summary, not transferred state', () => {
    // Load-bearing: without this the next agent can act as though it already
    // has the previous session's full tool history and context.
    const { markdown } = buildHandoffBrief(source())
    expect(markdown).toContain('not that session')
    expect(markdown).toMatch(/[Dd]o not start over|do not restart/)
  })

  it('reports a warning instead of a silent empty history when no transcript exists', () => {
    const { markdown, warning } = buildHandoffBrief(
      source({ transcript: null, missingReason: 'No transcript found for conversation x.' })
    )
    expect(warning).toBe('No transcript found for conversation x.')
    expect(markdown).toContain('No transcript found')
    expect(markdown).toContain('Ask the user')
  })

  it('surfaces an unreadable transcript as a warning and keeps going', () => {
    const { markdown, warning } = buildHandoffBrief(
      source({
        transcript: transcript({
          messages: [],
          filesTouched: [],
          unreadableReason: 'Cursor stores chats as opaque sqlite blobs.'
        })
      })
    )
    expect(warning).toContain('opaque sqlite blobs')
    expect(markdown).toContain('opaque sqlite blobs')
  })

  it('warns when the transcript parsed but held no messages', () => {
    const { warning } = buildHandoffBrief(source({ transcript: transcript({ messages: [] }) }))
    expect(warning).toBe('The source transcript contained no readable messages.')
  })

  it('carries only the trailing window of a long conversation', () => {
    const messages = Array.from({ length: 40 }, (_, i) => ({
      role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      text: `message ${i}`
    }))
    const { markdown } = buildHandoffBrief(source({ transcript: transcript({ messages }) }))
    expect(markdown).toContain(`last ${DEFAULT_LIMITS.maxMessages} message(s)`)
    expect(markdown).toContain('message 39')
    // Mid-conversation filler is dropped; only the first prompt is quoted above.
    expect(markdown).not.toContain('message 5\n')
  })

  it('truncates an individual oversized message', () => {
    const { markdown } = buildHandoffBrief(
      source({ transcript: transcript({ messages: [{ role: 'user', text: 'x'.repeat(9000) }] }) })
    )
    expect(markdown).toContain('[truncated')
    expect(markdown.length).toBeLessThan(9000)
  })

  it('caps the total brief size', () => {
    const messages = Array.from({ length: 12 }, () => ({
      role: 'assistant' as const,
      text: 'y'.repeat(1400)
    }))
    const { markdown } = buildHandoffBrief(source({ transcript: transcript({ messages }) }), {
      ...DEFAULT_LIMITS,
      maxTotalChars: 2000
    })
    expect(markdown.length).toBeLessThan(2200)
    expect(markdown).toContain('brief truncated')
  })

  it('notes a remote source whose transcript is not reachable locally', () => {
    const { warning } = buildHandoffBrief(
      source({ transcript: null, missingReason: 'The source session runs on a remote host.' })
    )
    expect(warning).toContain('remote host')
  })
})

describe('writeHandoffBrief', () => {
  it('writes the brief under the handoff dir, creating it if needed', () => {
    const dir = path.join(tmp, 'handoffs')
    const file = writeHandoffBrief(dir, 'new-session-id', '# hello')
    expect(file).toBe(path.join(dir, 'new-session-id.md'))
    expect(fs.readFileSync(file, 'utf-8')).toBe('# hello')
  })
})

describe('handoffPrompt', () => {
  it('points at the file rather than pasting the digest inline', () => {
    // File-based delivery dodges TUI paste limits and stays re-readable.
    const prompt = handoffPrompt('/tmp/handoffs/x.md', 'codex')
    expect(prompt).toContain('/tmp/handoffs/x.md')
    expect(prompt).toContain('Codex')
    expect(prompt).toContain('Do not start over')
  })
})

describe('forkedName', () => {
  it('marks where a forked session came from', () => {
    expect(forkedName('fix y-band bug', 'codex')).toBe('fix y-band bug ↪codex')
  })

  it('falls back when the source was unnamed', () => {
    expect(forkedName(null, 'cursor')).toBe('Handoff ↪cursor')
  })

  it('keeps long names bounded', () => {
    expect(forkedName('z'.repeat(200), 'claude').length).toBeLessThan(80)
  })
})
