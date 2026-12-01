import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// Mock electron's app to point at temp dirs we control.
let appData = ''
let userData = ''
vi.mock('electron', () => ({
  app: {
    getPath: (key: string) => (key === 'appData' ? appData : userData)
  }
}))

import { migrateLegacyUserData } from './user-data-migration'

let root: string

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-mig-'))
  appData = root
  // The v2 rename moves userData again, so this is the target dir under test.
  userData = path.join(root, 'Agent Space 3')
})

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true })
  vi.clearAllMocks()
})

function writeLegacyDb(dirName: string, contents = 'DB'): void {
  const dir = path.join(appData, dirName)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'sessions.db'), contents)
}

describe('migrateLegacyUserData', () => {
  it('copies the legacy cllama-herd database into the new userData dir', () => {
    writeLegacyDb('cllama-herd', 'LEGACY')
    migrateLegacyUserData()
    const migrated = path.join(userData, 'sessions.db')
    expect(fs.existsSync(migrated)).toBe(true)
    expect(fs.readFileSync(migrated, 'utf-8')).toBe('LEGACY')
  })

  it('does nothing when the new userData already has a database', () => {
    fs.mkdirSync(userData, { recursive: true })
    fs.writeFileSync(path.join(userData, 'sessions.db'), 'EXISTING')
    writeLegacyDb('cllama-herd', 'LEGACY')
    migrateLegacyUserData()
    expect(fs.readFileSync(path.join(userData, 'sessions.db'), 'utf-8')).toBe('EXISTING')
  })

  it('does nothing when there is no legacy database', () => {
    migrateLegacyUserData()
    expect(fs.existsSync(path.join(userData, 'sessions.db'))).toBe(false)
  })

  it('carries an Agent Space 1 database forward into Agent Space 3', () => {
    writeLegacyDb('Agent Space', 'V1')
    migrateLegacyUserData()
    expect(fs.readFileSync(path.join(userData, 'sessions.db'), 'utf-8')).toBe('V1')
  })

  it('judges recency by the WAL sidecar, where a live database keeps recent writes', () => {
    writeLegacyDb('cllama-herd', 'OLD')
    writeLegacyDb('Agent Space 2', 'CURRENT')
    const stale = new Date('2026-01-01')
    fs.utimesSync(path.join(appData, 'Agent Space 2', 'sessions.db'), stale, stale)
    fs.writeFileSync(path.join(appData, 'Agent Space 2', 'sessions.db-wal'), 'WAL')

    migrateLegacyUserData()

    expect(fs.readFileSync(path.join(userData, 'sessions.db'), 'utf-8')).toBe('CURRENT')
  })

  it('carries agent accounts and handoff briefs, not just the database', () => {
    const legacy = path.join(appData, 'Agent Space')
    writeLegacyDb('Agent Space', 'V1')
    // Accounts are hand-authenticated logins; losing them means signing in again.
    fs.writeFileSync(path.join(legacy, 'agent-profiles.json'), '{"profiles":[]}')
    // Briefs are referenced by absolute path from session rows.
    fs.mkdirSync(path.join(legacy, 'handoffs'), { recursive: true })
    fs.writeFileSync(path.join(legacy, 'handoffs', 'abc.md'), '# brief')

    migrateLegacyUserData()

    expect(fs.readFileSync(path.join(userData, 'agent-profiles.json'), 'utf-8')).toBe(
      '{"profiles":[]}'
    )
    expect(fs.readFileSync(path.join(userData, 'handoffs', 'abc.md'), 'utf-8')).toBe('# brief')
  })

  it('copies the WAL sidecars so a hot database is not left inconsistent', () => {
    const legacy = path.join(appData, 'Agent Space')
    writeLegacyDb('Agent Space', 'V1')
    fs.writeFileSync(path.join(legacy, 'sessions.db-wal'), 'WAL')
    fs.writeFileSync(path.join(legacy, 'sessions.db-shm'), 'SHM')
    migrateLegacyUserData()
    expect(fs.existsSync(path.join(userData, 'sessions.db-wal'))).toBe(true)
    expect(fs.existsSync(path.join(userData, 'sessions.db-shm'))).toBe(true)
  })

  it('prefers the newest legacy database when several exist', () => {
    // Across two renames the most recently used database should win, not the
    // one that happens to be first in the list.
    writeLegacyDb('cllama-herd', 'OLD')
    writeLegacyDb('Agent Space', 'NEW')
    const old = path.join(appData, 'cllama-herd', 'sessions.db')
    const recent = path.join(appData, 'Agent Space', 'sessions.db')
    fs.utimesSync(old, new Date(1_000_000), new Date(1_000_000))
    fs.utimesSync(recent, new Date(2_000_000), new Date(2_000_000))
    migrateLegacyUserData()
    expect(fs.readFileSync(path.join(userData, 'sessions.db'), 'utf-8')).toBe('NEW')
  })
})
