import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import Database from 'better-sqlite3'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runMigrations } from '../db/schema'
import { SessionStore } from './session-store'
import { AgentProfileStore } from './agent-profiles'
import { SessionLauncher } from './session-launcher'
import { resetClaims } from './session-id-detector'
import { encodeProjectDir } from './agents/claude'
import { encodeWorkspaceDir } from './agents/cursor'
import type { LaunchSpec } from './agents/types'

let tmp: string
let db: Database.Database
let sessionStore: SessionStore
let profiles: AgentProfileStore
let launcher: SessionLauncher
let pty: FakePtyManager
let broadcasts: string[]

/**
 * Records what would have been spawned. Test mode is reported as true so the
 * launcher skips binary-presence checks — the whole point is to exercise the
 * launch logic without any agent CLI installed.
 */
class FakePtyManager {
  created: {
    sessionId: string
    launch: LaunchSpec
    remoteHost?: string | null
    remoteCommand?: string
  }[] = []
  submitted: { sessionId: string; text: string }[] = []
  ready = true

  create(
    sessionId: string,
    options: { launch: LaunchSpec; remoteHost?: string | null; remoteCommand?: string }
  ): number {
    this.created.push({
      sessionId,
      launch: options.launch,
      remoteHost: options.remoteHost,
      remoteCommand: options.remoteCommand
    })
    return 4242
  }
  async waitForReady(): Promise<boolean> {
    return this.ready
  }
  submitText(sessionId: string, text: string): boolean {
    this.submitted.push({ sessionId, text })
    return true
  }
  isTestMode(): boolean {
    return true
  }
  alive = new Set<string>()
  written: { sessionId: string; data: string }[] = []
  killed: string[] = []
  isAlive(sessionId: string): boolean {
    return this.alive.has(sessionId)
  }
  write(sessionId: string, data: string): void {
    this.written.push({ sessionId, data })
  }
  kill(sessionId: string): void {
    this.killed.push(sessionId)
    this.alive.delete(sessionId)
  }
}

beforeEach(() => {
  resetClaims()
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-launcher-'))
  db = new Database(path.join(tmp, 'sessions.db'))
  runMigrations(db)
  sessionStore = new SessionStore(db, 'instance-a')
  profiles = new AgentProfileStore(path.join(tmp, 'profiles.json'))
  pty = new FakePtyManager()
  broadcasts = []
  launcher = new SessionLauncher(
    pty as never,
    sessionStore,
    profiles,
    (channel) => broadcasts.push(channel),
    path.join(tmp, 'handoffs')
  )
})

afterEach(() => {
  db.close()
  fs.rmSync(tmp, { recursive: true, force: true })
})

const baseRequest = { cwd: '/repo', cols: 80, rows: 24 }

describe('launching under a chosen account', () => {
  it('records agent, account and model on the session row', async () => {
    sessionStore.create({ id: 's1', cwd: '/repo' })
    const work = profiles.add({ kind: 'claude', label: 'Work' })

    await launcher.launch({
      ...baseRequest,
      sessionId: 's1',
      agentKind: 'claude',
      profileId: work.id,
      model: 'opus'
    })

    const session = sessionStore.getById('s1')
    expect(session?.agentKind).toBe('claude')
    expect(session?.profileId).toBe(work.id)
    expect(session?.model).toBe('opus')
    expect(session?.status).toBe('running')
    expect(session?.pid).toBe(4242)
    fs.rmSync(AgentProfileStore.resolvedDir(work), { recursive: true, force: true })
  })

  it('points the spawned process at that account config dir', async () => {
    sessionStore.create({ id: 's1', cwd: '/repo' })
    const work = profiles.add({ kind: 'claude', label: 'Work' })

    await launcher.launch({
      ...baseRequest,
      sessionId: 's1',
      agentKind: 'claude',
      profileId: work.id
    })

    const env = pty.created[0].launch.env
    // This env var is the entire mechanism for two independent Claude logins.
    expect(env.CLAUDE_CONFIG_DIR).toContain('claude-work')
    fs.rmSync(AgentProfileStore.resolvedDir(work), { recursive: true, force: true })
  })

  it('gives two sessions on different accounts different config dirs', async () => {
    const work = profiles.add({ kind: 'claude', label: 'Work' })
    sessionStore.create({ id: 'a', cwd: '/repo' })
    sessionStore.create({ id: 'b', cwd: '/repo' })

    await launcher.launch({
      ...baseRequest,
      sessionId: 'a',
      agentKind: 'claude',
      profileId: 'claude-default'
    })
    await launcher.launch({
      ...baseRequest,
      sessionId: 'b',
      agentKind: 'claude',
      profileId: work.id
    })

    const [first, second] = pty.created
    expect(first.launch.env.CLAUDE_CONFIG_DIR).not.toBe(second.launch.env.CLAUDE_CONFIG_DIR)
    fs.rmSync(AgentProfileStore.resolvedDir(work), { recursive: true, force: true })
  })

  it('falls back to the session row values when the request omits them', async () => {
    sessionStore.create({ id: 's1', cwd: '/repo', agentKind: 'codex', model: 'gpt-5.1-codex' })
    await launcher.launch({ ...baseRequest, sessionId: 's1' })
    expect(pty.created[0].launch.env.CODEX_HOME).toBeTruthy()
    expect(pty.created[0].launch.args).toContain('gpt-5.1-codex')
  })
})

describe('capturing the conversation id', () => {
  it('assigns one up front for claude, which accepts --session-id', async () => {
    sessionStore.create({ id: 's1', cwd: '/repo', agentKind: 'claude' })
    await launcher.launch({ ...baseRequest, sessionId: 's1', agentKind: 'claude' })

    const id = sessionStore.getById('s1')?.agentSessionId
    expect(id).toBeTruthy()
    expect(pty.created[0].launch.args).toContain('--session-id')
    expect(pty.created[0].launch.args).toContain(id)
    expect(broadcasts).toContain('session:updated')
  })

  it('does not invent an id for codex, which cannot be told one', async () => {
    sessionStore.create({ id: 's1', cwd: '/repo', agentKind: 'codex' })
    await launcher.launch({ ...baseRequest, sessionId: 's1', agentKind: 'codex' })
    // It gets detected asynchronously instead; inventing one here would record
    // an id that resolves to no transcript.
    expect(sessionStore.getById('s1')?.agentSessionId).toBeNull()
  })

  it('records the resumed id rather than a fresh one', async () => {
    sessionStore.create({ id: 's1', cwd: '/repo', agentKind: 'claude' })
    await launcher.launch({
      ...baseRequest,
      sessionId: 's1',
      agentKind: 'claude',
      resumeSessionId: 'existing-uuid'
    })
    expect(sessionStore.getById('s1')?.agentSessionId).toBe('existing-uuid')
    expect(pty.created[0].launch.args).toContain('--resume')
  })

  it('does not record a local conversation id for a remote session', async () => {
    sessionStore.create({ id: 's1', cwd: '~/repos/x', remoteHost: 'dev@host' })
    await launcher.launch({
      ...baseRequest,
      cwd: '~/repos/x',
      sessionId: 's1',
      remoteHost: 'dev@host'
    })
    // Remote transcripts live on the box; tmux handles reattach.
    expect(sessionStore.getById('s1')?.agentSessionId).toBeNull()
    expect(pty.created[0].remoteHost).toBe('dev@host')
  })

  it('passes a bare command name for remote spawns', async () => {
    sessionStore.create({ id: 's1', cwd: '~/x', remoteHost: 'dev@host', agentKind: 'codex' })
    await launcher.launch({
      ...baseRequest,
      cwd: '~/x',
      sessionId: 's1',
      remoteHost: 'dev@host',
      agentKind: 'codex'
    })
    // A local path like /Applications/Codex.app/... is meaningless over SSH.
    expect(pty.created[0].remoteCommand).toBe('codex')
  })
})

/**
 * ⚡ used to live only in renderer memory, so it silently evaporated: reopening a
 * session from the sidebar relaunched it with approvals back on, forking dropped
 * it, and restarting the app forgot it. It is now a persisted property of the
 * session, and every spawn path inherits it.
 */
describe('dangerous mode persistence', () => {
  const dangerousFlag = (index = 0): boolean =>
    pty.created[index].launch.args.includes('--dangerously-skip-permissions')

  it('persists ⚡ on the row at launch', async () => {
    sessionStore.create({ id: 's1', cwd: '/repo', dangerousMode: true })
    await launcher.launch({ ...baseRequest, sessionId: 's1' })
    expect(sessionStore.getById('s1')?.dangerousMode).toBe(true)
    expect(dangerousFlag()).toBe(true)
  })

  it('inherits ⚡ when a reopen does not mention it', async () => {
    // This is the sidebar-reopen path: it passes agent/account/model but not ⚡.
    sessionStore.create({ id: 's1', cwd: '/repo', dangerousMode: true })
    await launcher.launch({ ...baseRequest, sessionId: 's1', agentKind: 'claude' })
    expect(dangerousFlag()).toBe(true)
  })

  it('lets an explicit false turn it off, so the toggle still works', async () => {
    sessionStore.create({ id: 's1', cwd: '/repo', dangerousMode: true })
    await launcher.launch({ ...baseRequest, sessionId: 's1', dangerousMode: false })
    expect(dangerousFlag()).toBe(false)
    expect(sessionStore.getById('s1')?.dangerousMode).toBe(false)
  })

  it('does not enable it for a session that never asked', async () => {
    sessionStore.create({ id: 's1', cwd: '/repo' })
    await launcher.launch({ ...baseRequest, sessionId: 's1' })
    expect(dangerousFlag()).toBe(false)
    expect(sessionStore.getById('s1')?.dangerousMode).toBe(false)
  })

  it('carries ⚡ across a fork to another agent', () => {
    sessionStore.create({ id: 'src', cwd: '/repo', agentKind: 'claude', dangerousMode: true })
    const result = launcher.fork({ sourceSessionId: 'src', agentKind: 'codex' })
    if ('error' in result) throw new Error(result.error)
    // Continuing the same work must not quietly re-enable approval prompts.
    expect(result.session.dangerousMode).toBe(true)
  })

  it('allows a fork to explicitly opt out of ⚡', () => {
    sessionStore.create({ id: 'src', cwd: '/repo', agentKind: 'claude', dangerousMode: true })
    const result = launcher.fork({
      sourceSessionId: 'src',
      agentKind: 'codex',
      dangerousMode: false
    })
    if ('error' in result) throw new Error(result.error)
    expect(result.session.dangerousMode).toBe(false)
  })

  it('translates inherited ⚡ into the target agent own bypass flag', async () => {
    // The flags differ per CLI, so inheriting the boolean is not enough — the
    // forked session must spawn with Codex's spelling, not Claude's.
    sessionStore.create({ id: 'src', cwd: '/repo', agentKind: 'claude', dangerousMode: true })
    const result = launcher.fork({ sourceSessionId: 'src', agentKind: 'codex' })
    if ('error' in result) throw new Error(result.error)

    await launcher.launch({ ...baseRequest, sessionId: result.session.id })
    const args = pty.created[0].launch.args
    expect(args).toContain('--dangerously-bypass-approvals-and-sandbox')
    expect(args).not.toContain('--dangerously-skip-permissions')
  })
})

describe('locking', () => {
  it('refuses to launch a session owned by another instance', async () => {
    sessionStore.create({ id: 's1', cwd: '/repo' })
    new SessionStore(db, 'instance-b').lock('s1')

    const result = await launcher.launch({ ...baseRequest, sessionId: 's1' })
    expect(result.error).toContain('locked')
    expect(pty.created).toHaveLength(0)
  })
})

describe('forking to another agent', () => {
  /**
   * Set up a Claude source session whose transcript lives inside the test's temp
   * dir, via an account whose configDir points there. Keeps the test off the
   * developer's real ~/.claude entirely.
   */
  function seedClaudeSource(id: string, uuid: string, dirName: string): string {
    const cwd = path.join(tmp, dirName)
    fs.mkdirSync(cwd, { recursive: true })

    const sandbox = path.join(tmp, `cfg-${dirName}`)
    const profile = profiles.add({ kind: 'claude', label: `Sandbox ${dirName}` })
    // Repoint the account at the temp config dir instead of ~/.agent-space-profiles.
    fs.rmSync(AgentProfileStore.resolvedDir(profile), { recursive: true, force: true })
    profile.configDir = sandbox

    const projectDir = path.join(sandbox, 'projects', encodeProjectDir(cwd))
    fs.mkdirSync(projectDir, { recursive: true })
    fs.writeFileSync(
      path.join(projectDir, `${uuid}.jsonl`),
      [
        JSON.stringify({ type: 'user', cwd, message: { content: 'fix the y-band bug' } }),
        JSON.stringify({ type: 'assistant', message: { content: 'looking at scorer.py' } })
      ].join('\n')
    )

    sessionStore.create({
      id,
      cwd,
      agentKind: 'claude',
      profileId: profile.id,
      name: 'y-band bug'
    })
    sessionStore.update(id, { agentSessionId: uuid })
    return cwd
  }

  it('creates a new row and leaves the source untouched', () => {
    const cwd = seedClaudeSource('src', 'uuid-src', 'repo')

    const result = launcher.fork({ sourceSessionId: 'src', agentKind: 'codex' })
    expect('error' in result).toBe(false)
    if ('error' in result) return

    expect(result.session.id).not.toBe('src')
    expect(result.session.agentKind).toBe('codex')
    expect(result.session.cwd).toBe(cwd)
    expect(result.session.originSessionId).toBe('src')
    expect(result.session.originAgentKind).toBe('claude')
    expect(result.session.name).toContain('↪codex')

    // The source must remain resumable — a bad handoff should cost nothing.
    const stillThere = sessionStore.getById('src')
    expect(stillThere?.agentKind).toBe('claude')
    expect(stillThere?.agentSessionId).toBe('uuid-src')
  })

  it('writes a brief carrying the source conversation', () => {
    seedClaudeSource('src', 'uuid-src2', 'repo2')

    const result = launcher.fork({ sourceSessionId: 'src', agentKind: 'codex' })
    if ('error' in result) throw new Error(result.error)

    expect(result.warning).toBeNull()
    const brief = fs.readFileSync(result.handoffPath!, 'utf-8')
    expect(brief).toContain('fix the y-band bug')
    expect(brief).toContain('Handoff brief from Claude')

    const prompt = launcher.handoffPromptFor(result.session)
    expect(prompt).toContain(result.handoffPath!)
  })

  it('carries the brief across in the other direction too, codex to claude', () => {
    const cwd = path.join(tmp, 'repo3')
    fs.mkdirSync(cwd, { recursive: true })
    const sandbox = path.join(tmp, 'cfg-codex')
    const profile = profiles.add({ kind: 'codex', label: 'Sandbox codex' })
    fs.rmSync(AgentProfileStore.resolvedDir(profile), { recursive: true, force: true })
    profile.configDir = sandbox

    const uuid = 'cccccccc-1111-2222-3333-444444444444'
    const day = path.join(sandbox, 'sessions', '2026', '07', '29')
    fs.mkdirSync(day, { recursive: true })
    fs.writeFileSync(
      path.join(day, `rollout-2026-07-29T00-00-00-${uuid}.jsonl`),
      [
        JSON.stringify({ type: 'session_meta', payload: { session_id: uuid, cwd } }),
        JSON.stringify({
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: 'port the scorer to numpy' }]
          }
        })
      ].join('\n')
    )

    sessionStore.create({ id: 'src-codex', cwd, agentKind: 'codex', profileId: profile.id })
    sessionStore.update('src-codex', { agentSessionId: uuid })

    const result = launcher.fork({ sourceSessionId: 'src-codex', agentKind: 'claude' })
    if ('error' in result) throw new Error(result.error)
    expect(result.warning).toBeNull()
    const brief = fs.readFileSync(result.handoffPath!, 'utf-8')
    expect(brief).toContain('Handoff brief from Codex')
    expect(brief).toContain('port the scorer to numpy')
  })

  it('still forks, with a warning, when the source transcript is missing', () => {
    sessionStore.create({ id: 'src', cwd: '/repo', agentKind: 'claude' })
    const result = launcher.fork({ sourceSessionId: 'src', agentKind: 'codex' })
    if ('error' in result) throw new Error(result.error)
    // A usable session plus an honest warning beats refusing to fork.
    expect(result.session.id).toBeTruthy()
    expect(result.warning).toContain('no recorded conversation id')
  })

  it('warns that a remote source transcript is not readable locally', () => {
    sessionStore.create({ id: 'src', cwd: '~/x', remoteHost: 'dev@host', agentKind: 'claude' })
    sessionStore.update('src', { agentSessionId: 'uuid-remote' })
    const result = launcher.fork({ sourceSessionId: 'src', agentKind: 'codex' })
    if ('error' in result) throw new Error(result.error)
    expect(result.warning).toContain('remote host')
  })

  it('errors when the source session does not exist', () => {
    expect(launcher.fork({ sourceSessionId: 'nope', agentKind: 'codex' })).toEqual({
      error: 'Source session not found'
    })
  })
})

describe('priming a forked session', () => {
  it('injects the handoff prompt only after the target TUI is ready', async () => {
    sessionStore.create({ id: 's1', cwd: '/repo', agentKind: 'codex' })
    const readySpy = vi.spyOn(pty, 'waitForReady')

    await launcher.launch({
      ...baseRequest,
      sessionId: 's1',
      agentKind: 'codex',
      injectPrompt: 'Read /tmp/handoffs/x.md and continue.'
    })
    // Injection is fire-and-forget; let the microtask queue drain.
    await new Promise((r) => setTimeout(r, 10))

    expect(readySpy).toHaveBeenCalled()
    expect(pty.submitted).toEqual([
      { sessionId: 's1', text: 'Read /tmp/handoffs/x.md and continue.' }
    ])
  })

  it('does not inject if the session never became ready', async () => {
    pty.ready = false
    sessionStore.create({ id: 's1', cwd: '/repo', agentKind: 'codex' })

    await launcher.launch({ ...baseRequest, sessionId: 's1', injectPrompt: 'hello' })
    await new Promise((r) => setTimeout(r, 10))

    // Typing into a TUI that never painted would be swallowed anyway.
    expect(pty.submitted).toEqual([])
  })
})

/**
 * Every handoff direction, exhaustively.
 *
 * Nine combinations across three agents, including same-agent forks (moving work
 * to a different account of the same CLI, which the UI allows). Each source has a
 * real transcript in a sandboxed account, so this checks the part that actually
 * differs per agent: reading history and rendering it into a brief. The spawn side
 * is agent-agnostic and covered by the launch tests above.
 */
describe('handoff matrix: every agent to every agent', () => {
  const KINDS = ['claude', 'codex', 'cursor'] as const

  /** The distinctive prompt each source's transcript carries. */
  const promptFor = (kind: (typeof KINDS)[number]): string => `${kind} original request marker`

  /** Write a real-shaped transcript for `kind` in an isolated account. */
  function seedSource(
    kind: (typeof KINDS)[number],
    id: string
  ): { sessionId: string; cwd: string } {
    const cwd = path.join(tmp, `repo-${kind}-${id}`)
    fs.mkdirSync(cwd, { recursive: true })
    const sandbox = path.join(tmp, `cfg-${kind}-${id}`)

    const profile = profiles.add({ kind, label: `Src ${kind} ${id}` })
    fs.rmSync(AgentProfileStore.resolvedDir(profile), { recursive: true, force: true })
    if (kind === 'cursor') profile.dataDir = sandbox
    else profile.configDir = sandbox

    const conversationId = `${id}-1111-2222-3333-444444444444`
    const prompt = promptFor(kind)

    if (kind === 'claude') {
      const dir = path.join(sandbox, 'projects', encodeProjectDir(cwd))
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(
        path.join(dir, `${conversationId}.jsonl`),
        [
          JSON.stringify({ type: 'user', cwd, message: { content: prompt } }),
          JSON.stringify({
            type: 'assistant',
            message: {
              content: [
                { type: 'text', text: 'working on it' },
                { type: 'tool_use', input: { file_path: `${cwd}/marker.py` } }
              ]
            }
          })
        ].join('\n')
      )
    } else if (kind === 'codex') {
      const day = path.join(sandbox, 'sessions', '2026', '07', '29')
      fs.mkdirSync(day, { recursive: true })
      fs.writeFileSync(
        path.join(day, `rollout-2026-07-29T00-00-00-${conversationId}.jsonl`),
        [
          JSON.stringify({
            type: 'session_meta',
            payload: { session_id: conversationId, cwd }
          }),
          JSON.stringify({
            type: 'response_item',
            payload: {
              type: 'message',
              role: 'user',
              content: [{ type: 'input_text', text: prompt }]
            }
          }),
          JSON.stringify({
            type: 'response_item',
            payload: { type: 'custom_tool_call', name: 'exec', input: `*** Update File: marker.py` }
          })
        ].join('\n')
      )
    } else {
      const dir = path.join(
        sandbox,
        'projects',
        encodeWorkspaceDir(cwd),
        'agent-transcripts',
        conversationId
      )
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(
        path.join(dir, `${conversationId}.jsonl`),
        [
          JSON.stringify({
            role: 'user',
            message: {
              content: [
                {
                  type: 'text',
                  text: `<timestamp>now</timestamp>\n<user_query>\n${prompt}\n</user_query>`
                }
              ]
            }
          }),
          JSON.stringify({
            role: 'assistant',
            message: {
              content: [{ type: 'tool_use', name: 'Read', input: { path: `${cwd}/marker.py` } }]
            }
          })
        ].join('\n')
      )
    }

    const sessionId = `src-${kind}-${id}`
    sessionStore.create({
      id: sessionId,
      cwd,
      agentKind: kind,
      profileId: profile.id,
      name: `${kind} source`
    })
    sessionStore.update(sessionId, { agentSessionId: conversationId })
    return { sessionId, cwd }
  }

  for (const from of KINDS) {
    for (const to of KINDS) {
      const sameAgent = from === to
      it(`${from} → ${to}${sameAgent ? ' (different account)' : ''}`, () => {
        const { sessionId, cwd } = seedSource(from, `${from.slice(0, 2)}${to.slice(0, 2)}aaaa`)
        const target = profiles.add({ kind: to, label: `Dst ${to}` })

        const result = launcher.fork({
          sourceSessionId: sessionId,
          agentKind: to,
          profileId: target.id
        })
        if ('error' in result) throw new Error(`${from} → ${to} failed: ${result.error}`)

        // The source history was genuinely read — no degradation for any pairing.
        expect(result.warning).toBeNull()
        const brief = fs.readFileSync(result.handoffPath!, 'utf-8')
        expect(brief).toContain(promptFor(from))
        // The brief names where it came from, and stays honest about being a summary.
        expect(brief.toLowerCase()).toContain(from)
        expect(brief).toContain('not that session')
        // Files the source touched carry over.
        expect(brief).toContain('marker.py')

        // The new session targets the right agent and account, same directory.
        expect(result.session.agentKind).toBe(to)
        expect(result.session.profileId).toBe(target.id)
        expect(result.session.cwd).toBe(cwd)
        expect(result.session.originAgentKind).toBe(from)
        expect(result.session.originSessionId).toBe(sessionId)

        // The target is primed with a prompt pointing at the brief.
        expect(launcher.handoffPromptFor(result.session)).toContain(result.handoffPath!)

        // And the source is untouched, so nothing is lost by trying.
        const source = sessionStore.getById(sessionId)
        expect(source?.agentKind).toBe(from)
        expect(source?.agentSessionId).toBeTruthy()
      })
    }
  }
})

describe('SessionLauncher.restart', () => {
  const uuid = '11111111-2222-3333-4444-555555555555'

  function codexSession(events: string[]): void {
    const home = path.join(tmp, 'codex-home')
    const profile = profiles.add({ kind: 'codex', label: 'Sandbox codex' })
    fs.rmSync(AgentProfileStore.resolvedDir(profile), { recursive: true, force: true })
    profile.configDir = home
    const dir = path.join(home, 'sessions', '2026', '11', '10')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(
      path.join(dir, `rollout-2026-11-10T00-00-00-${uuid}.jsonl`),
      events.map((type) => JSON.stringify({ type: 'event_msg', payload: { type } })).join('\n')
    )
    sessionStore.create({ id: 's1', cwd: '/repo', agentKind: 'codex', profileId: profile.id })
    sessionStore.update('s1', { agentSessionId: uuid })
    pty.alive.add('s1')
  }

  it('interrupts a codex turn in flight and continues it under the new mode', async () => {
    codexSession(['task_started', 'task_complete', 'task_started'])
    await launcher.restart('s1', true)
    await vi.waitFor(() => expect(pty.submitted).toHaveLength(1))

    expect(pty.written).toEqual([{ sessionId: 's1', data: '\x1b' }])
    expect(pty.killed).toEqual(['s1'])
    expect(pty.created[0].launch.args).toEqual(
      expect.arrayContaining(['resume', uuid, '--dangerously-bypass-approvals-and-sandbox'])
    )
    expect(sessionStore.getById('s1')?.dangerousMode).toBe(true)
  })

  it('restarts an idle codex session without typing into it', async () => {
    codexSession(['task_started', 'task_complete'])
    await launcher.restart('s1', true)

    expect(pty.written).toEqual([])
    expect(pty.submitted).toEqual([])
    expect(pty.created[0].launch.args).toContain('--dangerously-bypass-approvals-and-sandbox')
  })

  it('turns the mode back off', async () => {
    codexSession(['task_started', 'turn_aborted'])
    sessionStore.update('s1', { dangerousMode: true })
    await launcher.restart('s1', false)

    expect(pty.created[0].launch.args).not.toContain('--dangerously-bypass-approvals-and-sandbox')
    expect(sessionStore.getById('s1')?.dangerousMode).toBe(false)
  })
})
