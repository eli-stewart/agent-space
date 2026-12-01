import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import Database from 'better-sqlite3'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runMigrations } from './schema'
import { SessionStore } from '../services/session-store'

let tmp: string
let dbPath: string

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-schema-'))
  dbPath = path.join(tmp, 'sessions.db')
})

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
})

/** The v1.3.0 table, before any multi-agent columns existed. */
function createLegacyDb(): Database.Database {
  const db = new Database(dbPath)
  db.exec(`
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY,
      name TEXT,
      cwd TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'idle',
      pid INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_output_preview TEXT,
      claude_session_id TEXT,
      locked_by TEXT,
      remote_host TEXT
    )
  `)
  return db
}

describe('migrating a pre-multi-agent database', () => {
  it('adds the new columns without touching existing rows', () => {
    const db = createLegacyDb()
    db.prepare(
      "INSERT INTO sessions (id, name, cwd, status, claude_session_id) VALUES ('old-1', 'legacy work', '/repo', 'idle', 'claude-uuid-1')"
    ).run()

    runMigrations(db)

    const columns = new Set(
      (db.prepare('PRAGMA table_info(sessions)').all() as { name: string }[]).map((c) => c.name)
    )
    for (const col of [
      'agent_kind',
      'profile_id',
      'model',
      'agent_session_id',
      'origin_session_id',
      'origin_agent_kind',
      'handoff_path'
    ]) {
      expect(columns.has(col)).toBe(true)
    }
    // The original column must survive: external readers still use it.
    expect(columns.has('claude_session_id')).toBe(true)
    db.close()
  })

  it('backfills the conversation id so legacy sessions stay resumable', () => {
    const db = createLegacyDb()
    db.prepare(
      "INSERT INTO sessions (id, cwd, claude_session_id) VALUES ('old-1', '/repo', 'claude-uuid-1')"
    ).run()

    runMigrations(db)

    const store = new SessionStore(db, 'instance-a')
    const session = store.getById('old-1')
    expect(session?.agentSessionId).toBe('claude-uuid-1')
    // Pre-existing rows are Claude sessions by definition.
    expect(session?.agentKind).toBe('claude')
    // The deprecated alias must keep the same value for herd-control consumers.
    expect(session?.claudeSessionId).toBe('claude-uuid-1')
    db.close()
  })

  it('leaves a session with no conversation id alone', () => {
    const db = createLegacyDb()
    db.prepare("INSERT INTO sessions (id, cwd) VALUES ('old-2', '/repo')").run()
    runMigrations(db)
    const session = new SessionStore(db, 'i').getById('old-2')
    expect(session?.agentSessionId).toBeNull()
    db.close()
  })

  it('is idempotent across repeated startups', () => {
    const db = createLegacyDb()
    db.prepare(
      "INSERT INTO sessions (id, cwd, claude_session_id) VALUES ('old-1', '/repo', 'uuid-1')"
    ).run()
    runMigrations(db)
    runMigrations(db)
    runMigrations(db)
    expect(new SessionStore(db, 'i').getById('old-1')?.agentSessionId).toBe('uuid-1')
    db.close()
  })

  it('does not overwrite an already-migrated id with the legacy column', () => {
    const db = createLegacyDb()
    runMigrations(db)
    const store = new SessionStore(db, 'i')
    store.create({ id: 'new-1', cwd: '/repo', agentKind: 'codex' })
    store.update('new-1', { agentSessionId: 'codex-uuid' })
    runMigrations(db)
    expect(store.getById('new-1')?.agentSessionId).toBe('codex-uuid')
    db.close()
  })
})

describe('writing the conversation id', () => {
  it('keeps both columns in sync so either name resolves the session', () => {
    const db = new Database(dbPath)
    runMigrations(db)
    const store = new SessionStore(db, 'i')
    store.create({ id: 's1', cwd: '/repo', agentKind: 'codex' })
    store.update('s1', { agentSessionId: 'codex-uuid' })

    const row = db.prepare('SELECT * FROM sessions WHERE id = ?').get('s1') as {
      agent_session_id: string
      claude_session_id: string
    }
    expect(row.agent_session_id).toBe('codex-uuid')
    expect(row.claude_session_id).toBe('codex-uuid')
    expect(store.findByAgentSessionId('codex-uuid')?.id).toBe('s1')
    db.close()
  })

  it('accepts the deprecated claudeSessionId input name', () => {
    const db = new Database(dbPath)
    runMigrations(db)
    const store = new SessionStore(db, 'i')
    store.create({ id: 's1', cwd: '/repo' })
    store.update('s1', { claudeSessionId: 'legacy-write' })
    expect(store.getById('s1')?.agentSessionId).toBe('legacy-write')
    db.close()
  })

  it('scopes used ids per agent so recovery cannot offer a foreign transcript', () => {
    const db = new Database(dbPath)
    runMigrations(db)
    const store = new SessionStore(db, 'i')
    store.create({ id: 'a', cwd: '/repo', agentKind: 'claude' })
    store.update('a', { agentSessionId: 'id-claude' })
    store.create({ id: 'b', cwd: '/repo', agentKind: 'codex' })
    store.update('b', { agentSessionId: 'id-codex' })

    expect([...store.getUsedAgentSessionIds('claude')]).toEqual(['id-claude'])
    expect([...store.getUsedAgentSessionIds('codex')]).toEqual(['id-codex'])
    expect(store.getUsedAgentSessionIds().size).toBe(2)
    db.close()
  })

  it('round-trips agent, account, model and fork provenance', () => {
    const db = new Database(dbPath)
    runMigrations(db)
    const store = new SessionStore(db, 'i')
    store.create({
      id: 'forked',
      cwd: '/repo',
      agentKind: 'codex',
      profileId: 'codex-work',
      model: 'gpt-5.1-codex',
      originSessionId: 'source-1',
      originAgentKind: 'claude',
      handoffPath: '/tmp/handoffs/forked.md',
      name: 'y-band ↪codex'
    })

    const session = store.getById('forked')
    expect(session).toMatchObject({
      agentKind: 'codex',
      profileId: 'codex-work',
      model: 'gpt-5.1-codex',
      originSessionId: 'source-1',
      originAgentKind: 'claude',
      handoffPath: '/tmp/handoffs/forked.md',
      name: 'y-band ↪codex'
    })
    db.close()
  })
})
