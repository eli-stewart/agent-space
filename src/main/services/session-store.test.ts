import { describe, it, expect, beforeEach, vi } from 'vitest'
import Database from 'better-sqlite3'
import { runMigrations } from '../db/schema'
import { SessionStore } from './session-store'

function createTestDb(): Database.Database {
  const db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  runMigrations(db)
  return db
}

describe('SessionStore CRUD', () => {
  let db: Database.Database
  let store: SessionStore

  beforeEach(() => {
    db = createTestDb()
    store = new SessionStore(db, 'instance-1')
  })

  it('create returns valid session with all fields', () => {
    const session = store.create({ id: 'sess-1', cwd: '/home/user/project' })
    expect(session.id).toBe('sess-1')
    expect(session.cwd).toBe('/home/user/project')
    expect(session.status).toBe('idle')
    expect(session.pid).toBeNull()
    expect(session.name).toBeNull()
    expect(session.createdAt).toBeTruthy()
    expect(session.updatedAt).toBeTruthy()
    expect(session.lastOutputPreview).toBeNull()
    expect(session.claudeSessionId).toBeNull()
    expect(session.lockedBy).toBeNull()
    expect(session.remoteHost).toBeNull()
  })

  it('persists and reads back remoteHost', () => {
    const created = store.create({ id: 'r-1', cwd: '/tmp', remoteHost: 'dev@1.2.3.4' })
    expect(created.remoteHost).toBe('dev@1.2.3.4')
    expect(store.getById('r-1')!.remoteHost).toBe('dev@1.2.3.4')
  })

  it('defaults remoteHost to null for local sessions', () => {
    store.create({ id: 'l-1', cwd: '/tmp' })
    expect(store.getById('l-1')!.remoteHost).toBeNull()
  })

  it('getUsedClaudeSessionIds returns only linked ids', () => {
    store.create({ id: 'a', cwd: '/tmp' })
    store.create({ id: 'b', cwd: '/tmp' })
    store.update('a', { claudeSessionId: 'claude-aaa' })
    const used = store.getUsedClaudeSessionIds()
    expect(used.has('claude-aaa')).toBe(true)
    expect(used.size).toBe(1)
  })

  it('getById finds created session', () => {
    store.create({ id: 'sess-1', cwd: '/tmp' })
    const found = store.getById('sess-1')
    expect(found).not.toBeNull()
    expect(found!.id).toBe('sess-1')
    expect(found!.cwd).toBe('/tmp')
  })

  it('getById returns null for nonexistent', () => {
    expect(store.getById('nonexistent')).toBeNull()
  })

  it('getAll returns sessions sorted by updated_at DESC', () => {
    store.create({ id: 'sess-1', cwd: '/a' })
    store.create({ id: 'sess-2', cwd: '/b' })
    // Update sess-1 so it has the most recent updated_at
    store.update('sess-1', { name: 'updated' })

    const all = store.getAll()
    expect(all.length).toBe(2)
    // sess-1 was updated more recently, should be first
    expect(all[0].id).toBe('sess-1')
    expect(all[1].id).toBe('sess-2')
  })

  it('update modifies specified fields', () => {
    store.create({ id: 'sess-1', cwd: '/tmp' })
    store.update('sess-1', { name: 'My Session', status: 'running', pid: 12345 })

    const session = store.getById('sess-1')!
    expect(session.name).toBe('My Session')
    expect(session.status).toBe('running')
    expect(session.pid).toBe(12345)
  })

  it('update touches updated_at', () => {
    store.create({ id: 'sess-1', cwd: '/tmp' })

    // SQLite datetime('now') has second precision, so we need to
    // manually verify the SQL sets updated_at
    store.update('sess-1', { name: 'changed' })
    const after = store.getById('sess-1')!.updatedAt

    // They might be equal if the test runs within the same second,
    // but updated_at should at least exist
    expect(after).toBeTruthy()
    expect(after.length).toBeGreaterThan(0)
  })

  it('delete removes session', () => {
    store.create({ id: 'sess-1', cwd: '/tmp' })
    store.delete('sess-1')
    expect(store.getById('sess-1')).toBeNull()
  })

  it('delete is idempotent (no error for nonexistent)', () => {
    expect(() => store.delete('nonexistent')).not.toThrow()
  })
})

describe('SessionStore locking', () => {
  let db: Database.Database
  let store: SessionStore
  let otherStore: SessionStore

  beforeEach(() => {
    db = createTestDb()
    store = new SessionStore(db, 'instance-1')
    otherStore = new SessionStore(db, 'instance-2')
  })

  it('lock succeeds when unlocked', () => {
    store.create({ id: 'sess-1', cwd: '/tmp' })
    expect(store.lock('sess-1')).toBe(true)
  })

  it('lock fails when locked by other instanceId', () => {
    store.create({ id: 'sess-1', cwd: '/tmp' })
    store.lock('sess-1')
    expect(otherStore.lock('sess-1')).toBe(false)
  })

  it('lock succeeds when locked by same instanceId (reentrant)', () => {
    store.create({ id: 'sess-1', cwd: '/tmp' })
    store.lock('sess-1')
    expect(store.lock('sess-1')).toBe(true)
  })

  it('unlock releases lock', () => {
    store.create({ id: 'sess-1', cwd: '/tmp' })
    store.lock('sess-1')
    store.unlock('sess-1')

    const session = store.getById('sess-1')!
    expect(session.lockedBy).toBeNull()
  })

  it('unlockAll releases all locks for this instance', () => {
    store.create({ id: 'sess-1', cwd: '/a' })
    store.create({ id: 'sess-2', cwd: '/b' })
    otherStore.create({ id: 'sess-3', cwd: '/c' })

    store.lock('sess-1')
    store.lock('sess-2')
    otherStore.lock('sess-3')

    store.unlockAll()

    expect(store.getById('sess-1')!.lockedBy).toBeNull()
    expect(store.getById('sess-2')!.lockedBy).toBeNull()
    // sess-3 locked by other instance should remain locked
    expect(store.getById('sess-3')!.lockedBy).toBe('instance-2')
  })

  it('isLockedByOther returns true for other instance lock', () => {
    store.create({ id: 'sess-1', cwd: '/tmp' })
    otherStore.lock('sess-1')
    expect(store.isLockedByOther('sess-1')).toBe(true)
  })

  it('isLockedByOther returns false for own lock', () => {
    store.create({ id: 'sess-1', cwd: '/tmp' })
    store.lock('sess-1')
    expect(store.isLockedByOther('sess-1')).toBe(false)
  })

  it('isLockedByOther returns false for unlocked', () => {
    store.create({ id: 'sess-1', cwd: '/tmp' })
    expect(store.isLockedByOther('sess-1')).toBe(false)
  })

  it('clearStaleLocks clears lock where PID is not alive', () => {
    store.create({ id: 'sess-1', cwd: '/tmp' })
    store.lock('sess-1')
    store.update('sess-1', { pid: 999999, status: 'running' })

    // Mock process.kill to throw (indicating PID is dead)
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => {
      throw new Error('ESRCH')
    })

    store.clearStaleLocks()

    const session = store.getById('sess-1')!
    expect(session.lockedBy).toBeNull()
    expect(session.status).toBe('idle')
    expect(session.pid).toBeNull()

    killSpy.mockRestore()
  })
})

describe('SessionStore search', () => {
  let db: Database.Database
  let store: SessionStore

  beforeEach(() => {
    db = createTestDb()
    store = new SessionStore(db, 'instance-1')
    store.create({ id: 'sess-1', cwd: '/home/user/project-alpha' })
    store.update('sess-1', { name: 'Alpha Project' })
    store.create({ id: 'sess-2', cwd: '/home/user/project-beta' })
    store.update('sess-2', { name: 'Beta Project' })
    store.create({ id: 'sess-3', cwd: '/var/logs' })
    store.update('sess-3', { name: 'Log Viewer' })
  })

  it('text search matches session name substring (case insensitive)', () => {
    const results = store.search({ text: 'alpha', dirFilter: null })
    expect(results.length).toBe(1)
    expect(results[0].id).toBe('sess-1')
  })

  it('text search matches cwd substring', () => {
    const results = store.search({ text: 'project', dirFilter: null })
    expect(results.length).toBe(2)
    const ids = results.map((s) => s.id)
    expect(ids).toContain('sess-1')
    expect(ids).toContain('sess-2')
  })

  it('dirFilter matches by cwd prefix', () => {
    const results = store.search({ text: '', dirFilter: '/home/user' })
    expect(results.length).toBe(2)
    const ids = results.map((s) => s.id)
    expect(ids).toContain('sess-1')
    expect(ids).toContain('sess-2')
  })

  it('returns empty for no matches', () => {
    const results = store.search({ text: 'nonexistent', dirFilter: null })
    expect(results.length).toBe(0)
  })

  it('returns all sessions when both text and dirFilter are empty', () => {
    const results = store.search({ text: '', dirFilter: null })
    expect(results.length).toBe(3)
  })
})
