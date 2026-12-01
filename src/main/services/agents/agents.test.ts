import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { AGENT_KINDS, type AgentProfile } from '../../../shared/agents'
import { getAdapter } from './index'
import { claudeAdapter, encodeProjectDir } from './claude'
import { codexAdapter } from './codex'
import { cursorAdapter, cursorWorkspaceHash, encodeWorkspaceDir } from './cursor'
import { antigravityAdapter } from './antigravity'

let tmp: string

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-adapters-'))
})

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
})

const claudeProfile = (dir: string): AgentProfile => ({
  id: 'claude-x',
  kind: 'claude',
  label: 'X',
  configDir: dir
})
const codexProfile = (dir: string): AgentProfile => ({
  id: 'codex-x',
  kind: 'codex',
  label: 'X',
  configDir: dir
})
const cursorProfile = (dir: string): AgentProfile => ({
  id: 'cursor-x',
  kind: 'cursor',
  label: 'X',
  dataDir: dir
})

describe('getAdapter', () => {
  it('resolves every agent kind', () => {
    expect(getAdapter('claude').kind).toBe('claude')
    expect(getAdapter('codex').kind).toBe('codex')
    expect(getAdapter('cursor').kind).toBe('cursor')
  })
})

describe('claude launch spec', () => {
  it('isolates a named account with CLAUDE_CONFIG_DIR and unsets CLAUDECODE', () => {
    const spec = claudeAdapter.buildLaunch({ profile: claudeProfile('/cfg/a'), cwd: '/repo' })
    expect(spec.env.CLAUDE_CONFIG_DIR).toBe('/cfg/a')
    // A nested claude refuses to start if this is inherited.
    expect(spec.env.CLAUDECODE).toBeUndefined()
    expect('CLAUDECODE' in spec.env).toBe(true)
  })

  /**
   * Regression: v2 shipped setting CLAUDE_CONFIG_DIR for every account, including
   * the default one. That is not a no-op — it makes the CLI read
   * `<dir>/.credentials.json` and stop consulting the keychain, so a machine with a
   * current keychain login but a stale credentials file (the normal state) got
   * "Failed to authenticate: OAuth session expired and could not be refreshed" on
   * every session. Reproduced exactly by adding the variable at a shell.
   */
  it('does NOT set CLAUDE_CONFIG_DIR for the default account', () => {
    for (const profile of [
      { id: 'claude-default', kind: 'claude' as const, label: 'Default', configDir: '~/.claude' },
      // No configDir at all resolves to the same place.
      { id: 'claude-bare', kind: 'claude' as const, label: 'Bare' }
    ]) {
      const spec = claudeAdapter.buildLaunch({ profile, cwd: '/repo' })
      expect(spec.env.CLAUDE_CONFIG_DIR).toBeUndefined()
      expect('CLAUDE_CONFIG_DIR' in spec.env).toBe(false)
      // Still has to be unset, default account or not.
      expect('CLAUDECODE' in spec.env).toBe(true)
    }
  })

  it('does not set CLAUDE_CONFIG_DIR for a default-account login either', () => {
    const spec = claudeAdapter.buildLoginLaunch(
      { id: 'claude-default', kind: 'claude', label: 'Default', configDir: '~/.claude' },
      '/repo'
    )
    // Otherwise /login would write into a file the CLI then ignores.
    expect('CLAUDE_CONFIG_DIR' in spec.env).toBe(false)
  })

  it('still sets it for a login on a named account, which is the whole point', () => {
    const spec = claudeAdapter.buildLoginLaunch(claudeProfile('/cfg/work'), '/repo')
    expect(spec.env.CLAUDE_CONFIG_DIR).toBe('/cfg/work')
  })

  it('forces a caller-chosen conversation id for new sessions', () => {
    const spec = claudeAdapter.buildLaunch({
      profile: claudeProfile('/cfg'),
      cwd: '/repo',
      newSessionId: 'abc-123'
    })
    expect(spec.args).toContain('--session-id')
    expect(spec.args).toContain('abc-123')
  })

  it('resumes instead of preassigning when both are supplied', () => {
    const spec = claudeAdapter.buildLaunch({
      profile: claudeProfile('/cfg'),
      cwd: '/repo',
      newSessionId: 'new-id',
      resumeSessionId: 'old-id'
    })
    expect(spec.args).toContain('--resume')
    expect(spec.args).toContain('old-id')
    expect(spec.args).not.toContain('--session-id')
  })

  it('passes dangerous mode and model flags', () => {
    const spec = claudeAdapter.buildLaunch({
      profile: claudeProfile('/cfg'),
      cwd: '/repo',
      dangerousMode: true,
      model: 'opus'
    })
    expect(spec.args).toContain('--dangerously-skip-permissions')
    expect(spec.args.join(' ')).toContain('--model opus')
  })

  it('encodes project dirs the way Claude Code does', () => {
    expect(encodeProjectDir('/Users/me/Projects/app')).toBe('-Users-me-Projects-app')
  })

  it('finds a transcript under the profile config dir, not ~/.claude', () => {
    const projectDir = path.join(tmp, 'projects', encodeProjectDir('/repo'))
    fs.mkdirSync(projectDir, { recursive: true })
    fs.writeFileSync(path.join(projectDir, 'sess-1.jsonl'), '')
    const found = claudeAdapter.findTranscript(claudeProfile(tmp), 'sess-1', '/repo')
    expect(found).toBe(path.join(projectDir, 'sess-1.jsonl'))
  })

  it('parses messages and edited file paths', () => {
    const file = path.join(tmp, 'sess-2.jsonl')
    fs.writeFileSync(
      file,
      [
        JSON.stringify({ type: 'user', cwd: '/repo', message: { content: 'fix the bug' } }),
        JSON.stringify({
          type: 'assistant',
          message: {
            content: [
              { type: 'text', text: 'on it' },
              { type: 'tool_use', input: { file_path: '/repo/src/a.ts' } }
            ]
          }
        })
      ].join('\n')
    )
    const t = claudeAdapter.readTranscript(file)
    expect(t.cwd).toBe('/repo')
    expect(t.messages.map((m) => m.role)).toEqual(['user', 'assistant'])
    expect(t.filesTouched).toEqual(['/repo/src/a.ts'])
  })
})

describe('codex launch spec', () => {
  it('points config and history at the account with CODEX_HOME', () => {
    const spec = codexAdapter.buildLaunch({ profile: codexProfile('/cfg/c'), cwd: '/repo' })
    expect(spec.env.CODEX_HOME).toBe('/cfg/c')
  })

  it('forwards CODEX_API_KEY when the account names a var that is set', () => {
    // Not required for isolation (CODEX_HOME already does that) but supported as
    // an alternative to an interactive login.
    const varName = 'AGENTSPACE_TEST_CODEX_KEY'
    delete process.env[varName]
    const profile = { ...codexProfile('/cfg'), apiKeyEnv: varName }
    expect(codexAdapter.buildLaunch({ profile, cwd: '/repo' }).env.CODEX_API_KEY).toBeUndefined()

    process.env[varName] = 'codex-secret'
    try {
      expect(codexAdapter.buildLaunch({ profile, cwd: '/repo' }).env.CODEX_API_KEY).toBe(
        'codex-secret'
      )
    } finally {
      delete process.env[varName]
    }
  })

  it('reports logged-out for an empty CODEX_HOME, and logged-in once auth.json exists', () => {
    // Decisive for Codex: an empty CODEX_HOME really has no credentials — verified
    // against the CLI, which returns 401 rather than falling back elsewhere.
    expect(codexAdapter.authStatus(codexProfile(tmp))).toBe('logged-out')
    fs.writeFileSync(path.join(tmp, 'auth.json'), '{}')
    expect(codexAdapter.authStatus(codexProfile(tmp))).toBe('logged-in')
  })

  it('uses the resume subcommand, which must come before flags', () => {
    const spec = codexAdapter.buildLaunch({
      profile: codexProfile('/cfg'),
      cwd: '/repo',
      resumeSessionId: 'uuid-1',
      dangerousMode: true
    })
    expect(spec.args[0]).toBe('resume')
    expect(spec.args[1]).toBe('uuid-1')
    expect(spec.args).toContain('--dangerously-bypass-approvals-and-sandbox')
  })

  it('cannot preassign a conversation id', () => {
    expect(codexAdapter.supportsPreassignedSessionId).toBe(false)
    const spec = codexAdapter.buildLaunch({
      profile: codexProfile('/cfg'),
      cwd: '/repo',
      newSessionId: 'ignored'
    })
    expect(spec.args).not.toContain('ignored')
  })

  it('extracts the uuid from a date-nested rollout path', () => {
    const rel = '2026/07/29/rollout-2026-07-29T13-57-22-019fafaa-ee38-7d31-b988-c2d59b57b265.jsonl'
    expect(codexAdapter.sessionIdFromTranscriptPath(rel)).toBe(
      '019fafaa-ee38-7d31-b988-c2d59b57b265'
    )
  })

  it('ignores non-rollout files', () => {
    expect(codexAdapter.sessionIdFromTranscriptPath('2026/07/29/notes.jsonl')).toBeNull()
  })

  it('snapshots recursively across the date-nested tree', () => {
    const day = path.join(tmp, 'sessions', '2026', '07', '29')
    fs.mkdirSync(day, { recursive: true })
    const name = 'rollout-2026-07-29T00-00-00-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.jsonl'
    fs.writeFileSync(path.join(day, name), '')
    const snap = codexAdapter.snapshotTranscripts(codexProfile(tmp), '/repo')
    expect([...snap]).toEqual([`2026/07/29/${name}`])
  })

  it('parses session_meta, messages, and compacted replacement history', () => {
    const file = path.join(tmp, 'rollout-x-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.jsonl')
    fs.writeFileSync(
      file,
      [
        JSON.stringify({
          type: 'session_meta',
          payload: { session_id: 'sess-codex', cwd: '/repo' }
        }),
        // developer messages are harness context, not user intent
        JSON.stringify({
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'developer',
            content: [{ type: 'input_text', text: 'harness noise' }]
          }
        }),
        JSON.stringify({
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: 'do the thing' }]
          }
        }),
        JSON.stringify({
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: 'done' }]
          }
        }),
        JSON.stringify({
          type: 'response_item',
          payload: {
            type: 'custom_tool_call',
            name: 'exec',
            input: '*** Update File: src/b.ts\n*** Add File: src/c.ts'
          }
        }),
        JSON.stringify({
          type: 'compacted',
          payload: {
            replacement_history: [
              {
                type: 'message',
                role: 'user',
                content: [{ type: 'input_text', text: 'earlier ask' }]
              }
            ]
          }
        })
      ].join('\n')
    )

    const t = codexAdapter.readTranscript(file)
    expect(t.agentSessionId).toBe('sess-codex')
    expect(t.cwd).toBe('/repo')
    expect(t.messages.map((m) => m.text)).toEqual(['do the thing', 'done', 'earlier ask'])
    expect(t.messages.some((m) => m.text === 'harness noise')).toBe(false)
    expect(t.filesTouched.sort()).toEqual(['src/b.ts', 'src/c.ts'])
  })

  // Regression: observed on a real rollout. apply_patch bodies arrive as a
  // JSON-encoded string, so the line break after the path is a literal \n
  // two-char sequence. A greedy `(.+)` swallowed the whole patch body as the
  // "path", producing multi-kilobyte garbage in the handoff brief.
  it('stops a captured path at an escaped newline in a JSON-encoded patch', () => {
    const file = path.join(tmp, 'rollout-y-11111111-2222-3333-4444-555555555555.jsonl')
    const escapedPatch =
      'tools.exec({"cmd":"*** Update File: src/real.ts\\n@@\\n-old\\n+new\\n*** End Patch"})'
    fs.writeFileSync(
      file,
      JSON.stringify({
        type: 'response_item',
        payload: { type: 'custom_tool_call', name: 'exec', input: escapedPatch }
      })
    )
    const t = codexAdapter.readTranscript(file)
    expect(t.filesTouched).toEqual(['src/real.ts'])
  })

  // Regression: a real rollout opened with a <recommended_plugins> catalogue,
  // which became the brief's "Original request" instead of the actual task.
  it('drops harness envelopes so the first user message is real intent', () => {
    const file = path.join(tmp, 'rollout-z-66666666-7777-8888-9999-aaaaaaaaaaaa.jsonl')
    fs.writeFileSync(
      file,
      [
        JSON.stringify({
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: '<recommended_plugins>\nBox (box@openai)' }]
          }
        }),
        JSON.stringify({
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: 'pick up where we left off' }]
          }
        })
      ].join('\n')
    )
    const t = codexAdapter.readTranscript(file)
    expect(t.messages[0].text).toBe('pick up where we left off')
  })
})

describe('cursor launch spec', () => {
  it('sets CURSOR_DATA_DIR so chat state is per-profile', () => {
    const spec = cursorAdapter.buildLaunch({ profile: cursorProfile('/data/x'), cwd: '/repo' })
    expect(spec.env.CURSOR_DATA_DIR).toBe('/data/x')
  })

  it('uses --force for dangerous mode and --resume for reopening', () => {
    const spec = cursorAdapter.buildLaunch({
      profile: cursorProfile('/data'),
      cwd: '/repo',
      dangerousMode: true,
      resumeSessionId: 'chat-1'
    })
    expect(spec.args).toContain('--force')
    expect(spec.args.join(' ')).toContain('--resume chat-1')
  })

  it('forwards an api key only when the profile names a var that is actually set', () => {
    const varName = 'AGENTSPACE_TEST_CURSOR_KEY'
    delete process.env[varName]
    const profile = { ...cursorProfile('/data'), apiKeyEnv: varName }

    expect(cursorAdapter.buildLaunch({ profile, cwd: '/repo' }).env.CURSOR_API_KEY).toBeUndefined()

    process.env[varName] = 'secret-value'
    try {
      expect(cursorAdapter.buildLaunch({ profile, cwd: '/repo' }).env.CURSOR_API_KEY).toBe(
        'secret-value'
      )
    } finally {
      delete process.env[varName]
    }
  })

  it('keys chats by md5 of the resolved workspace path', () => {
    // Matches the hash the shipped CLI computes in its own state module.
    expect(cursorWorkspaceHash('/repo')).toMatch(/^[0-9a-f]{32}$/)
    expect(cursorWorkspaceHash('/repo')).toBe(cursorWorkspaceHash('/repo/'))
  })

  it('extracts the chat id from a <chatId>/<chatId>.jsonl path', () => {
    const id = '7329a1ed-24f5-41d2-9ef6-481d44a59527'
    expect(cursorAdapter.sessionIdFromTranscriptPath(`${id}/${id}.jsonl`)).toBe(id)
    expect(cursorAdapter.sessionIdFromTranscriptPath('store.db')).toBeNull()
  })

  it('encodes the workspace dir the way the CLI does', () => {
    // Confirmed against a real run: separators collapse to single dashes and the
    // leading dash from the absolute path is trimmed.
    expect(encodeWorkspaceDir('/private/tmp/a b/repo')).toBe('private-tmp-a-b-repo')
  })

  /**
   * Cursor's readable history is JSONL under the account's data dir, NOT the
   * home-anchored sqlite store the bundle also writes. Established by running a
   * real chat: the JSONL moves with CURSOR_DATA_DIR, store.db does not.
   */
  it('parses a real-shaped cursor transcript, unwrapping the query envelope', () => {
    const id = 'aaaaaaaa-1111-2222-3333-444444444444'
    const dir = path.join(tmp, 'projects', 'x', 'agent-transcripts', id)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(
      path.join(dir, `${id}.jsonl`),
      [
        // Verbatim shape: the prompt arrives wrapped in timestamp + user_query.
        JSON.stringify({
          role: 'user',
          message: {
            content: [
              {
                type: 'text',
                text: '<timestamp>Wednesday, Jul 29, 2026, 5:00 PM (UTC-7)</timestamp>\n<user_query>\nwhat does scorer.py do?\n</user_query>'
              }
            ]
          }
        }),
        JSON.stringify({
          role: 'assistant',
          message: {
            content: [{ type: 'tool_use', name: 'Read', input: { path: '/repo/scorer.py' } }]
          }
        }),
        JSON.stringify({
          role: 'assistant',
          message: { content: [{ type: 'text', text: 'it sums the v field.' }] }
        }),
        // Not a message; must not become one.
        JSON.stringify({ type: 'turn_ended', status: 'success' })
      ].join('\n')
    )

    const t = cursorAdapter.readTranscript(path.join(dir, `${id}.jsonl`))
    expect(t.unreadableReason).toBeUndefined()
    expect(t.messages.map((m) => [m.role, m.text])).toEqual([
      ['user', 'what does scorer.py do?'],
      ['assistant', 'it sums the v field.']
    ])
    expect(t.filesTouched).toEqual(['/repo/scorer.py'])

    const meta = cursorAdapter.readTranscriptMeta(path.join(dir, `${id}.jsonl`))
    expect(meta.firstUserMessage).toBe('what does scorer.py do?')
  })

  it('returns an empty transcript for a missing file rather than throwing', () => {
    const t = cursorAdapter.readTranscript(path.join(tmp, 'nope', 'x.jsonl'))
    expect(t.messages).toEqual([])
  })
})

/**
 * Indexing and recovery previews run once per transcript across an entire history.
 * On one real machine that is 3484 Claude transcripts totalling 5.2 GB plus 48
 * Codex rollouts totalling 287 MB. Reading those in full at startup hung the
 * Electron main process hard enough to kill unrelated e2e tests, so the metadata
 * read must stay bounded to the head of the file.
 */
describe('readTranscriptMeta is bounded', () => {
  const PAD_LINE = `${JSON.stringify({ type: 'padding', blob: 'z'.repeat(900) })}\n`

  it('reads claude metadata from the head', () => {
    const file = path.join(tmp, 'head.jsonl')
    fs.writeFileSync(
      file,
      JSON.stringify({ type: 'user', cwd: '/repo', message: { content: 'the real task' } }) + '\n'
    )
    expect(claudeAdapter.readTranscriptMeta(file)).toEqual({
      cwd: '/repo',
      firstUserMessage: 'the real task'
    })
  })

  it('does not read a claude transcript beyond the head window', () => {
    const file = path.join(tmp, 'huge.jsonl')
    // 1 MB of padding, then the only metadata — past the 512 KB head window.
    const padding = PAD_LINE.repeat(1100)
    fs.writeFileSync(
      file,
      padding +
        JSON.stringify({ type: 'user', cwd: '/never-read', message: { content: 'too deep' } }) +
        '\n'
    )
    // The metadata must sit past the 512 KB head window for this to prove anything.
    expect(padding.length).toBeGreaterThan(512 * 1024)

    const meta = claudeAdapter.readTranscriptMeta(file)
    // Finding nothing is the correct, cheap outcome; finding it would mean the
    // whole file was read.
    expect(meta.cwd).toBeNull()
    expect(meta.firstUserMessage).toBeNull()
  })

  it('reads codex metadata from the head and skips harness envelopes', () => {
    const file = path.join(tmp, 'meta-codex.jsonl')
    fs.writeFileSync(
      file,
      [
        JSON.stringify({ type: 'session_meta', payload: { session_id: 'x', cwd: '/repo' } }),
        JSON.stringify({
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: '<recommended_plugins>\nnoise' }]
          }
        }),
        JSON.stringify({
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: 'the real task' }]
          }
        })
      ].join('\n')
    )
    expect(codexAdapter.readTranscriptMeta(file)).toEqual({
      cwd: '/repo',
      firstUserMessage: 'the real task'
    })
  })

  it('does not read a codex rollout beyond the head window', () => {
    const file = path.join(tmp, 'huge-codex.jsonl')
    fs.writeFileSync(
      file,
      PAD_LINE.repeat(1100) +
        JSON.stringify({ type: 'session_meta', payload: { session_id: 'x', cwd: '/never-read' } })
    )
    expect(codexAdapter.readTranscriptMeta(file).cwd).toBeNull()
  })

  it('returns empty metadata for an unreadable file instead of throwing', () => {
    const missing = path.join(tmp, 'nope.jsonl')
    expect(claudeAdapter.readTranscriptMeta(missing)).toEqual({
      cwd: null,
      firstUserMessage: null
    })
    expect(codexAdapter.readTranscriptMeta(missing)).toEqual({
      cwd: null,
      firstUserMessage: null
    })
  })
})

describe('antigravity adapter', () => {
  const profile: AgentProfile = { id: 'agy-x', kind: 'antigravity', label: 'x' }

  it('resumes by conversation id and maps ⚡ to the skip-permissions flag', () => {
    const spec = antigravityAdapter.buildLaunch({
      profile,
      cwd: '/repo',
      resumeSessionId: 'conv-1',
      dangerousMode: true,
      model: 'pro'
    })
    expect(spec.args).toEqual([
      '--conversation',
      'conv-1',
      '--dangerously-skip-permissions',
      '--model',
      'pro'
    ])
  })

  it('recognises only the transcript file inside a brain directory', () => {
    const rel = 'conv-1/.system_generated/logs/transcript.jsonl'
    expect(antigravityAdapter.sessionIdFromTranscriptPath(rel)).toBe('conv-1')
    expect(antigravityAdapter.sessionIdFromTranscriptPath('conv-1/scratch/notes.jsonl')).toBeNull()
  })

  it('parses a real-shaped transcript and reads the workspace from the summaries db', () => {
    const id = 'd638e795-8149-436b-9a36-4ea3510d56b8'
    const logs = path.join(tmp, 'brain', id, '.system_generated', 'logs')
    fs.mkdirSync(logs, { recursive: true })
    const file = path.join(logs, 'transcript.jsonl')
    fs.writeFileSync(
      file,
      [
        JSON.stringify({
          type: 'USER_INPUT',
          content:
            '<USER_REQUEST>\nwrite hello.txt\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: x.\n</ADDITIONAL_METADATA>'
        }),
        JSON.stringify({ type: 'SYSTEM_MESSAGE', content: 'not sent by the user' }),
        JSON.stringify({
          type: 'PLANNER_RESPONSE',
          content: '',
          tool_calls: [{ name: 'write_file', args: { Path: '"/repo/hello.txt"' } }]
        }),
        JSON.stringify({ type: 'GENERIC', content: 'Created file.' }),
        JSON.stringify({ type: 'PLANNER_RESPONSE', content: 'Created hello.txt.' })
      ].join('\n')
    )
    const db = new Database(path.join(tmp, 'conversation_summaries.db'))
    db.exec('CREATE TABLE conversation_summaries (conversation_id text, workspace_uris text)')
    db.prepare('INSERT INTO conversation_summaries VALUES (?, ?)').run(id, '["file:///repo"]')
    db.close()

    const t = antigravityAdapter.readTranscript(file)
    expect(t.agentSessionId).toBe(id)
    expect(t.cwd).toBe('/repo')
    expect(t.messages.map((m) => [m.role, m.text])).toEqual([
      ['user', 'write hello.txt'],
      ['assistant', 'Created hello.txt.']
    ])
    expect(t.filesTouched).toEqual(['/repo/hello.txt'])
    expect(antigravityAdapter.readTranscriptMeta(file)).toEqual({
      cwd: '/repo',
      firstUserMessage: 'write hello.txt'
    })
  })
})

describe('binary resolution', () => {
  it('reports install hints for every agent', () => {
    for (const kind of AGENT_KINDS) {
      expect(getAdapter(kind).installHint.length).toBeGreaterThan(0)
    }
  })

  it('returns null rather than throwing when a binary is absent', () => {
    // resolveBinary must be safe to call regardless of what is installed.
    for (const kind of AGENT_KINDS) {
      const result = getAdapter(kind).resolveBinary()
      expect(result === null || typeof result === 'string').toBe(true)
    }
  })
})
