import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import Database from 'better-sqlite3'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runMigrations } from '../db/schema'
import { SessionStore } from './session-store'
import { AgentProfileStore } from './agent-profiles'
import { indexExistingSessions } from './session-indexer'
import { encodeProjectDir } from './agents/claude'

let tmp: string
let db: Database.Database
let sessionStore: SessionStore
let profiles: AgentProfileStore
let claudeCfg: string
let codexHome: string
let repo: string

/** An account whose config dir is inside the temp tree, never the real home. */
function sandboxProfile(kind: 'claude' | 'codex', dir: string): string {
  const profile = profiles.add({ kind, label: `Sandbox ${kind}` })
  fs.rmSync(AgentProfileStore.resolvedDir(profile), { recursive: true, force: true })
  profile.configDir = dir
  return profile.id
}

function writeClaudeTranscript(uuid: string, cwd: string, prompt = 'do the thing'): void {
  const dir = path.join(claudeCfg, 'projects', encodeProjectDir(cwd))
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(
    path.join(dir, `${uuid}.jsonl`),
    `${JSON.stringify({ type: 'user', cwd, message: { content: prompt } })}\n`
  )
}

function writeCodexRollout(uuid: string, cwd: string, prompt = 'codex work'): void {
  const dir = path.join(codexHome, 'sessions', '2026', '07', '29')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(
    path.join(dir, `rollout-2026-07-29T10-00-00-${uuid}.jsonl`),
    [
      JSON.stringify({ type: 'session_meta', payload: { session_id: uuid, cwd } }),
      JSON.stringify({
        type: 'response_item',
        payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: prompt }] }
      })
    ].join('\n')
  )
}

const UUID_A = 'aaaaaaaa-1111-2222-3333-444444444444'
const UUID_B = 'bbbbbbbb-1111-2222-3333-444444444444'

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-indexer-'))
  db = new Database(path.join(tmp, 'sessions.db'))
  runMigrations(db)
  sessionStore = new SessionStore(db, 'instance-a')
  profiles = new AgentProfileStore(path.join(tmp, 'profiles.json'))
  claudeCfg = path.join(tmp, 'claude-cfg')
  codexHome = path.join(tmp, 'codex-home')
  repo = path.join(tmp, 'repo')
  fs.mkdirSync(repo, { recursive: true })
  // Drop the seeded default accounts so tests only see sandboxed ones.
  for (const p of profiles.list()) profiles.remove(p.id)
})

afterEach(() => {
  db.close()
  fs.rmSync(tmp, { recursive: true, force: true })
})

describe('importing existing conversations', () => {
  it('imports a claude transcript with its cwd and first prompt as the name', async () => {
    sandboxProfile('claude', claudeCfg)
    writeClaudeTranscript(UUID_A, repo, 'fix the y-band bug')

    expect(await indexExistingSessions(sessionStore, profiles)).toBe(1)
    const [session] = sessionStore.getAll()
    expect(session.cwd).toBe(repo)
    expect(session.agentKind).toBe('claude')
    expect(session.agentSessionId).toBe(UUID_A)
    expect(session.name).toBe('fix the y-band bug')
  })

  it('imports codex rollouts too, tagged as codex', async () => {
    sandboxProfile('codex', codexHome)
    writeCodexRollout(UUID_A, repo, 'port the scorer')

    expect(await indexExistingSessions(sessionStore, profiles)).toBe(1)
    const [session] = sessionStore.getAll()
    expect(session.agentKind).toBe('codex')
    expect(session.agentSessionId).toBe(UUID_A)
    expect(session.name).toBe('port the scorer')
  })

  it('skips a transcript whose cwd no longer exists', async () => {
    sandboxProfile('claude', claudeCfg)
    writeClaudeTranscript(UUID_A, path.join(tmp, 'deleted-repo'))
    expect(await indexExistingSessions(sessionStore, profiles)).toBe(0)
  })

  it('is idempotent across restarts', async () => {
    sandboxProfile('claude', claudeCfg)
    writeClaudeTranscript(UUID_A, repo)

    expect(await indexExistingSessions(sessionStore, profiles)).toBe(1)
    expect(await indexExistingSessions(sessionStore, profiles)).toBe(0)
    expect(sessionStore.getAll()).toHaveLength(1)
  })

  it('keeps the same uuid separate across two different agents', async () => {
    sandboxProfile('claude', claudeCfg)
    sandboxProfile('codex', codexHome)
    // Conversation ids are only unique per agent, so a collision must not hide one.
    writeClaudeTranscript(UUID_A, repo)
    writeCodexRollout(UUID_A, repo)

    expect(await indexExistingSessions(sessionStore, profiles)).toBe(2)
    expect(
      sessionStore
        .getAll()
        .map((s) => s.agentKind)
        .sort()
    ).toEqual(['claude', 'codex'])
  })
})

/**
 * The duplication gap: a session whose conversation id was never captured (app
 * closed between the agent writing its transcript and detection noticing, most
 * likely right after a cross-agent fork) used to leave a dead empty row behind
 * while its transcript came back as a second entry.
 */
describe('adopting orphaned transcripts', () => {
  it('completes a waiting row instead of adding a duplicate', async () => {
    const profileId = sandboxProfile('codex', codexHome)
    // The row a fork left behind: right agent and cwd, no transcript linked.
    sessionStore.create({
      id: 'forked-row',
      cwd: repo,
      agentKind: 'codex',
      profileId,
      name: 'y-band bug ↪codex',
      originSessionId: 'source-1',
      originAgentKind: 'claude',
      handoffPath: '/tmp/handoffs/forked-row.md'
    })
    writeCodexRollout(UUID_A, repo)

    await indexExistingSessions(sessionStore, profiles)

    const sessions = sessionStore.getAll()
    expect(sessions).toHaveLength(1)
    expect(sessions[0].id).toBe('forked-row')
    expect(sessions[0].agentSessionId).toBe(UUID_A)
    // Fork provenance and the chosen name must survive adoption.
    expect(sessions[0].name).toBe('y-band bug ↪codex')
    expect(sessions[0].originAgentKind).toBe('claude')
    expect(sessions[0].handoffPath).toBe('/tmp/handoffs/forked-row.md')
  })

  it('fills in a blank name when adopting', async () => {
    const profileId = sandboxProfile('codex', codexHome)
    sessionStore.create({ id: 'row', cwd: repo, agentKind: 'codex', profileId })
    writeCodexRollout(UUID_A, repo, 'the real prompt')

    await indexExistingSessions(sessionStore, profiles)
    expect(sessionStore.getById('row')?.name).toBe('the real prompt')
  })

  it('never adopts a row belonging to a different agent', async () => {
    sandboxProfile('claude', claudeCfg)
    const codexId = sandboxProfile('codex', codexHome)
    // An empty Claude row in the same cwd must not swallow a Codex transcript.
    sessionStore.create({ id: 'claude-row', cwd: repo, agentKind: 'claude' })
    writeCodexRollout(UUID_A, repo)

    await indexExistingSessions(sessionStore, profiles)

    expect(sessionStore.getById('claude-row')?.agentSessionId).toBeNull()
    const codexSessions = sessionStore.getAll().filter((s) => s.agentKind === 'codex')
    expect(codexSessions).toHaveLength(1)
    expect(codexSessions[0].agentSessionId).toBe(UUID_A)
    expect(codexSessions[0].profileId).toBe(codexId)
  })

  it('never adopts a row in a different directory', async () => {
    const profileId = sandboxProfile('codex', codexHome)
    const other = path.join(tmp, 'other-repo')
    fs.mkdirSync(other, { recursive: true })
    sessionStore.create({ id: 'other-row', cwd: other, agentKind: 'codex', profileId })
    writeCodexRollout(UUID_A, repo)

    await indexExistingSessions(sessionStore, profiles)

    expect(sessionStore.getById('other-row')?.agentSessionId).toBeNull()
    expect(sessionStore.getAll()).toHaveLength(2)
  })

  it('never adopts a row that already has a transcript', async () => {
    const profileId = sandboxProfile('codex', codexHome)
    sessionStore.create({ id: 'linked', cwd: repo, agentKind: 'codex', profileId })
    sessionStore.update('linked', { agentSessionId: UUID_B })
    writeCodexRollout(UUID_A, repo)

    await indexExistingSessions(sessionStore, profiles)

    expect(sessionStore.getById('linked')?.agentSessionId).toBe(UUID_B)
    expect(sessionStore.getAll()).toHaveLength(2)
  })

  it('gives two orphaned transcripts two different rows', async () => {
    const profileId = sandboxProfile('codex', codexHome)
    sessionStore.create({ id: 'row-1', cwd: repo, agentKind: 'codex', profileId })
    sessionStore.create({ id: 'row-2', cwd: repo, agentKind: 'codex', profileId })
    writeCodexRollout(UUID_A, repo)
    writeCodexRollout(UUID_B, repo)

    await indexExistingSessions(sessionStore, profiles)

    const linked = sessionStore
      .getAll()
      .map((s) => s.agentSessionId)
      .filter(Boolean)
      .sort()
    expect(linked).toEqual([UUID_A, UUID_B].sort())
    // Neither transcript created an extra row.
    expect(sessionStore.getAll()).toHaveLength(2)
  })

  it('does not adopt across accounts of the same agent', async () => {
    const accountA = sandboxProfile('codex', codexHome)
    const otherHome = path.join(tmp, 'codex-home-b')
    const accountB = sandboxProfile('codex', otherHome)
    // Empty row on account B; the transcript belongs to account A.
    sessionStore.create({ id: 'row-b', cwd: repo, agentKind: 'codex', profileId: accountB })
    writeCodexRollout(UUID_A, repo)

    await indexExistingSessions(sessionStore, profiles)

    expect(sessionStore.getById('row-b')?.agentSessionId).toBeNull()
    const onA = sessionStore.getAll().find((s) => s.profileId === accountA)
    expect(onA?.agentSessionId).toBe(UUID_A)
  })
})
