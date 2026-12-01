import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AgentProfileStore, defaultState } from './agent-profiles'

let tmp: string
let file: string

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-profiles-'))
  file = path.join(tmp, 'agent-profiles.json')
})

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
})

describe('AgentProfileStore seeding', () => {
  it('seeds one profile per agent pointing at the dirs each CLI already uses', () => {
    const store = new AgentProfileStore(file)
    const kinds = store.list().map((p) => p.kind)
    expect(kinds).toEqual(['claude', 'codex', 'cursor', 'antigravity'])
    expect(store.get('claude-default')?.configDir).toBe('~/.claude')
    expect(store.get('codex-default')?.configDir).toBe('~/.codex')
  })

  it('does not resurrect an account the user removed', () => {
    // Re-seeding per missing agent would undo a deliberate removal on next launch.
    fs.writeFileSync(
      file,
      JSON.stringify({
        profiles: [{ id: 'claude-default', kind: 'claude', label: 'C', configDir: '~/.claude' }],
        defaults: { claude: 'claude-default' }
      })
    )
    const store = new AgentProfileStore(file)
    expect(store.listForKind('codex')).toHaveLength(0)
    expect(store.listForKind('cursor')).toHaveLength(0)
  })

  it('still launches an agent that has no account, using the built-in default', () => {
    fs.writeFileSync(
      file,
      JSON.stringify({
        profiles: [{ id: 'claude-default', kind: 'claude', label: 'C', configDir: '~/.claude' }],
        defaults: {}
      })
    )
    const store = new AgentProfileStore(file)
    const resolved = store.resolve('codex', null)
    expect(resolved.kind).toBe('codex')
    expect(resolved.configDir).toBe('~/.codex')
  })

  it('a removal survives a reload', () => {
    const store = new AgentProfileStore(file)
    const extra = store.add({ kind: 'claude', label: 'Work' })
    fs.rmSync(AgentProfileStore.resolvedDir(extra), { recursive: true, force: true })
    for (const p of store.list()) store.remove(p.id)

    expect(new AgentProfileStore(file).list()).toEqual([])
  })

  it('falls back to defaults when the file is corrupt', () => {
    fs.writeFileSync(file, 'not json at all')
    expect(new AgentProfileStore(file).list()).toHaveLength(defaultState().profiles.length)
  })
})

describe('adding accounts', () => {
  it('creates an isolated config dir for a second Claude login', () => {
    const store = new AgentProfileStore(file)
    const profile = store.add({ kind: 'claude', label: 'Work' })
    expect(profile.id).toBe('claude-work')
    // A distinct config dir is exactly what makes two logins independent.
    expect(profile.configDir).not.toBe('~/.claude')
    expect(profile.configDir).toContain('claude-work')
    expect(store.listForKind('claude')).toHaveLength(2)
  })

  it('never collides ids for duplicate labels', () => {
    const store = new AgentProfileStore(file)
    const a = store.add({ kind: 'claude', label: 'Work' })
    const b = store.add({ kind: 'claude', label: 'Work' })
    expect(a.id).not.toBe(b.id)
  })

  it('uses an api key env var for cursor, whose credentials cannot be relocated', () => {
    const store = new AgentProfileStore(file)
    const profile = store.add({ kind: 'cursor', label: 'Alt' })
    expect(profile.apiKeyEnv).toBe('CURSOR_API_KEY')
    expect(profile.configDir).toBeUndefined()
    expect(profile.dataDir).toBeTruthy()
  })

  it('persists across instances', () => {
    new AgentProfileStore(file).add({ kind: 'claude', label: 'Work' })
    expect(new AgentProfileStore(file).get('claude-work')).toBeTruthy()
  })
})

describe('resolving the profile for a session', () => {
  it('prefers the requested profile', () => {
    const store = new AgentProfileStore(file)
    store.add({ kind: 'claude', label: 'Work' })
    expect(store.resolve('claude', 'claude-work').id).toBe('claude-work')
  })

  it('ignores a profile belonging to a different agent', () => {
    const store = new AgentProfileStore(file)
    expect(store.resolve('claude', 'codex-default').kind).toBe('claude')
  })

  it('falls back to the kind default, then to any profile of that kind', () => {
    const store = new AgentProfileStore(file)
    store.add({ kind: 'claude', label: 'Work' })
    store.setDefault('claude', 'claude-work')
    expect(store.resolve('claude', null).id).toBe('claude-work')
    // A session pointing at a deleted profile must still launch.
    expect(store.resolve('claude', 'claude-deleted-long-ago').kind).toBe('claude')
  })
})

describe('removing accounts', () => {
  it('keeps the config dir on disk so the login is not destroyed', () => {
    const store = new AgentProfileStore(file)
    const profile = store.add({ kind: 'claude', label: 'Work' })
    const dir = AgentProfileStore.resolvedDir(profile)
    expect(fs.existsSync(dir)).toBe(true)

    store.remove(profile.id)
    expect(store.get(profile.id)).toBeNull()
    // Removing from the list must not be a destructive credential delete.
    expect(fs.existsSync(dir)).toBe(true)
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('reassigns the default when the default is removed', () => {
    const store = new AgentProfileStore(file)
    const work = store.add({ kind: 'claude', label: 'Work' })
    store.setDefault('claude', work.id)
    store.remove(work.id)
    expect(store.getDefaultId('claude')).toBe('claude-default')
  })
})

describe('auth status', () => {
  it('reports logged-in when a config dir holds credentials', () => {
    const store = new AgentProfileStore(file)
    const profile = store.add({ kind: 'claude', label: 'Work' })
    const dir = AgentProfileStore.resolvedDir(profile)
    fs.writeFileSync(path.join(dir, '.credentials.json'), '{}')
    expect(store.info().find((p) => p.id === profile.id)?.authStatus).toBe('logged-in')
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('reports logged-out for a fresh empty config dir', () => {
    const store = new AgentProfileStore(file)
    const profile = store.add({ kind: 'claude', label: 'Fresh' })
    expect(store.info().find((p) => p.id === profile.id)?.authStatus).toBe('logged-out')
    fs.rmSync(AgentProfileStore.resolvedDir(profile), { recursive: true, force: true })
  })

  it('never claims the default Claude profile is logged out, since it may use the keychain', () => {
    // Absence of ~/.claude/.credentials.json does not prove being signed out.
    const store = new AgentProfileStore(file)
    const status = store.info().find((p) => p.id === 'claude-default')?.authStatus
    expect(['logged-in', 'unknown']).toContain(status)
  })
})
