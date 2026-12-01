import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { firstUserMessage, scanTranscripts, type RecoveryCandidate } from './transcript-recovery'

let dir: string

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-rec-'))
})

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

function writeTranscript(id: string, lines: object[], mtimeMs?: number): string {
  const file = path.join(dir, `${id}.jsonl`)
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  if (mtimeMs) fs.utimesSync(file, new Date(mtimeMs), new Date(mtimeMs))
  return file
}

function scanDir(idsInUse: Set<string>, limit?: number): RecoveryCandidate[] {
  const relPaths = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')) : []
  return scanTranscripts('claude', dir, relPaths, idsInUse, limit)
}

describe('firstUserMessage', () => {
  it('returns the first real user prompt, skipping metadata lines', () => {
    const file = writeTranscript('s', [
      { type: 'mode' },
      { type: 'file-history-snapshot' },
      { type: 'user', message: { content: 'fix the parser bug' } }
    ])
    expect(firstUserMessage('claude', file)).toBe('fix the parser bug')
  })

  it('extracts text from array-shaped content', () => {
    const file = writeTranscript('s', [
      { type: 'user', message: { content: [{ type: 'text', text: 'hello world' }] } }
    ])
    expect(firstUserMessage('claude', file)).toBe('hello world')
  })

  it('skips tool-result / command envelope messages', () => {
    const file = writeTranscript('s', [
      { type: 'user', message: { content: '<command-name>research</command-name>' } },
      { type: 'user', message: { content: 'the actual question' } }
    ])
    expect(firstUserMessage('claude', file)).toBe('the actual question')
  })

  it('truncates long prompts', () => {
    const file = writeTranscript('s', [{ type: 'user', message: { content: 'x'.repeat(500) } }])
    expect(firstUserMessage('claude', file).length).toBeLessThanOrEqual(140)
  })

  it('reads a codex rollout with the codex parser', () => {
    const file = path.join(
      dir,
      'rollout-2026-07-29T00-00-00-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.jsonl'
    )
    fs.writeFileSync(
      file,
      [
        JSON.stringify({
          type: 'session_meta',
          payload: { session_id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', cwd: '/repo' }
        }),
        JSON.stringify({
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: 'codex prompt' }]
          }
        })
      ].join('\n')
    )
    expect(firstUserMessage('codex', file)).toBe('codex prompt')
  })
})

describe('scanTranscripts', () => {
  it('lists transcripts newest-first with previews and sizes', () => {
    writeTranscript('older', [{ type: 'user', message: { content: 'older one' } }], 1_000_000)
    writeTranscript('newer', [{ type: 'user', message: { content: 'newer one' } }], 2_000_000)

    const result = scanDir(new Set())
    expect(result.map((c) => c.agentSessionId)).toEqual(['newer', 'older'])
    expect(result[0].preview).toBe('newer one')
    expect(result[0].sizeBytes).toBeGreaterThan(0)
  })

  it('keeps claudeSessionId as an alias of agentSessionId for existing IPC consumers', () => {
    writeTranscript('abc', [{ type: 'user', message: { content: 'a' } }])
    const [candidate] = scanDir(new Set())
    expect(candidate.claudeSessionId).toBe(candidate.agentSessionId)
  })

  it('flags transcripts already linked to another session', () => {
    writeTranscript('taken', [{ type: 'user', message: { content: 'a' } }])
    writeTranscript('free', [{ type: 'user', message: { content: 'b' } }])

    const result = scanDir(new Set(['taken']))
    const byId = Object.fromEntries(result.map((c) => [c.agentSessionId, c.linkedToOther]))
    expect(byId.taken).toBe(true)
    expect(byId.free).toBe(false)
  })

  it('respects the limit', () => {
    for (let i = 0; i < 5; i++) {
      writeTranscript(`s${i}`, [{ type: 'user', message: { content: `m${i}` } }], 1_000_000 + i)
    }
    expect(scanDir(new Set(), 3)).toHaveLength(3)
  })

  it('returns empty for a missing directory', () => {
    expect(scanTranscripts('claude', path.join(dir, 'nope'), ['a.jsonl'], new Set())).toEqual([])
  })
})
