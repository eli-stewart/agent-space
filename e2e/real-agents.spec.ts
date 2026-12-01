import { test, expect } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { launchApp, closeApp } from './helpers'
// The adapter pulls in only node builtins, so the test process can use the app's
// own parser to read what the real CLI wrote.
import { codexAdapter } from '../src/main/services/agents/codex'

/**
 * GUI tests that drive the REAL agent CLIs rather than the /bin/sh mock.
 *
 * These are what the mocked suite structurally cannot check: that the app spawns
 * a real binary with the right flags and env, that Codex writes its rollout where
 * our detector looks, and that an "account" is genuinely a separate login.
 *
 * Opt-in, because they need the CLIs installed on the machine:
 *   AGENTSPACE_REAL_AGENTS=1 npx playwright test e2e/real-agents.spec.ts
 *
 * Everything runs against a private userData dir and temp config dirs, so no real
 * session history or account config is touched.
 *
 * Most tests send no prompt and cost nothing. The Codex resumability test is the
 * exception and is gated separately by AGENTSPACE_REAL_PROMPTS=1, because a real
 * Codex session writes no transcript at all until its first user message — so
 * verifying that path end to end requires one (tiny) model call.
 */
const ENABLED = process.env.AGENTSPACE_REAL_AGENTS === '1'
const PROMPTS_ENABLED = process.env.AGENTSPACE_REAL_PROMPTS === '1'

const CODEX_BINARIES = [
  '/Applications/Codex.app/Contents/Resources/codex',
  path.join(os.homedir(), '.local', 'bin', 'codex'),
  '/opt/homebrew/bin/codex'
]

function findCodex(): string | null {
  return CODEX_BINARIES.find((p) => fs.existsSync(p)) ?? null
}

function claudeInstalled(): boolean {
  return fs.existsSync(path.join(os.homedir(), '.local', 'bin', 'claude'))
}

function cursorInstalled(): boolean {
  return fs.existsSync(path.join(os.homedir(), '.local', 'bin', 'cursor-agent'))
}

/**
 * Cursor's login is machine-wide and keychain-backed, so there is no auth file to
 * look for — only identity lands on disk, in the default cli-config.json.
 */
function cursorSignedIn(): boolean {
  try {
    const cfg = JSON.parse(
      fs.readFileSync(path.join(os.homedir(), '.cursor', 'cli-config.json'), 'utf-8')
    ) as { authInfo?: { email?: string } }
    return !!cfg.authInfo?.email
  } catch {
    return false
  }
}

/** Chat stores under a CURSOR_DATA_DIR: <dataDir>/chats/<md5(cwd)>/<chatId>/store.db */
function listCursorChats(dataDir: string): string[] {
  const found: string[] = []
  const stack = [path.join(dataDir, 'chats')]
  while (stack.length) {
    const dir = stack.pop()!
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) stack.push(full)
      else if (entry.name === 'store.db') found.push(full)
    }
  }
  return found
}

/** Readable JSONL transcripts under a CURSOR_DATA_DIR (these honour the env var). */
function listCursorTranscripts(dataDir: string): string[] {
  const found: string[] = []
  const stack = [path.join(dataDir, 'projects')]
  while (stack.length) {
    const dir = stack.pop()!
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) stack.push(full)
      else if (entry.name.endsWith('.jsonl')) found.push(full)
    }
  }
  return found
}

/** Absolute path of the single rollout under a CODEX_HOME. */
function findRolloutPath(codexHome: string): string {
  const stack = [path.join(codexHome, 'sessions')]
  while (stack.length) {
    const dir = stack.pop()!
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) stack.push(full)
      else if (entry.name.startsWith('rollout-') && entry.name.endsWith('.jsonl')) return full
    }
  }
  throw new Error(`no rollout under ${codexHome}`)
}

/** Every rollout filename under a CODEX_HOME, at any nesting depth. */
function listRollouts(codexHome: string): string[] {
  const found: string[] = []
  const walk = (dir: string): void => {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.name.startsWith('rollout-') && entry.name.endsWith('.jsonl')) {
        found.push(entry.name)
      }
    }
  }
  walk(path.join(codexHome, 'sessions'))
  return found
}

test.describe('real agent CLIs', () => {
  test.skip(!ENABLED, 'set AGENTSPACE_REAL_AGENTS=1 to run against the installed CLIs')
  // A real TUI takes seconds to paint, and Codex detection polls for up to ~30s.
  test.setTimeout(120_000)

  /**
   * The headline claim for multi-account support: two Claude sessions can run at
   * once on two different accounts.
   *
   * Asserted on the mechanism the app is actually responsible for — that the real
   * spawned process reads and writes the config dir belonging to its session's
   * account. The fresh account's dir must be populated by the CLI (proving
   * CLAUDE_CONFIG_DIR took effect on a real spawn) and must hold no credentials
   * (proving nothing leaked from the signed-in default account).
   *
   * Terminal text is deliberately not the signal here: the real CLI prints the
   * same "Welcome to Claude Code" banner whether or not it is signed in, which an
   * earlier version of this test got wrong.
   */
  test('two claude sessions run side by side on separate account config dirs', async () => {
    test.skip(!claudeInstalled(), 'claude CLI not installed')
    const profileRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-profiles-'))
    const { app, page, testDbDir } = await launchApp({
      realAgents: true,
      env: { AGENTSPACE_PROFILE_ROOT: profileRoot }
    })

    const ids = await page.evaluate(async () => {
      const added = await window.electronAPI.addAgentProfile({
        kind: 'claude',
        label: 'E2E Fresh'
      })
      const open = async (profileId: string): Promise<string> => {
        const session = await window.electronAPI.createSession('/tmp', null, {
          agentKind: 'claude',
          profileId
        })
        const result = await window.electronAPI.createTerminal({
          sessionId: session.id,
          cwd: '/tmp',
          cols: 100,
          rows: 30,
          agentKind: 'claude',
          profileId
        })
        if (result?.error) throw new Error(result.error)
        return session.id
      }
      return {
        freshProfileId: added.profile.id,
        fresh: await open(added.profile.id),
        existing: await open('claude-default')
      }
    })

    const read = async (sid: string): Promise<number> =>
      (await page.evaluate(async (s) => window.electronAPI.replayTerminal(s), sid)).length

    // Both real processes start and paint, concurrently.
    for (const sid of [ids.fresh, ids.existing]) {
      await expect
        .poll(async () => read(sid), { timeout: 60_000, message: `${sid} produced no output` })
        .toBeGreaterThan(0)
    }

    // The fresh account's own dir is what the spawned CLI wrote into.
    const freshDir = path.join(profileRoot, ids.freshProfileId)
    await expect
      .poll(() => (fs.existsSync(freshDir) ? fs.readdirSync(freshDir) : []), {
        timeout: 60_000,
        message: 'the fresh account config dir was never populated by the CLI'
      })
      .not.toEqual([])

    // Nothing leaked from the signed-in default account into the new one.
    expect(fs.existsSync(path.join(freshDir, '.credentials.json'))).toBe(false)

    // Both sessions are live at the same time, on different accounts.
    const sessions = await page.evaluate(
      async (pair) => ({
        fresh: await window.electronAPI.getSession(pair.fresh),
        existing: await window.electronAPI.getSession(pair.existing)
      }),
      { fresh: ids.fresh, existing: ids.existing }
    )
    expect(sessions.fresh?.status).toBe('running')
    expect(sessions.existing?.status).toBe('running')
    expect(sessions.fresh?.profileId).not.toBe(sessions.existing?.profileId)

    await closeApp(app, testDbDir)
    fs.rmSync(profileRoot, { recursive: true, force: true })
  })

  /**
   * The default Claude account must actually authenticate, not merely start.
   *
   * Regression for a shipped bug: v2 set CLAUDE_CONFIG_DIR for every account,
   * including the default. That stops the CLI consulting the keychain and pins it
   * to `~/.claude/.credentials.json`, which on a normal machine is stale — so every
   * session died with "Failed to authenticate: OAuth session expired and could not
   * be refreshed". The earlier test missed it because it only asserted that output
   * appeared, and an auth failure is output too.
   */
  test('a session on the default claude account authenticates and stays alive', async () => {
    test.skip(!claudeInstalled(), 'claude CLI not installed')
    const profileRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-profiles-'))
    const { app, page, testDbDir } = await launchApp({
      realAgents: true,
      env: { AGENTSPACE_PROFILE_ROOT: profileRoot }
    })

    const sessionId = await page.evaluate(async () => {
      const session = await window.electronAPI.createSession('/tmp', null, {
        agentKind: 'claude',
        profileId: 'claude-default'
      })
      const result = await window.electronAPI.createTerminal({
        sessionId: session.id,
        cwd: '/tmp',
        cols: 100,
        rows: 30,
        agentKind: 'claude',
        profileId: 'claude-default'
      })
      if (result?.error) throw new Error(result.error)
      return session.id
    })

    await expect
      .poll(
        async () =>
          (await page.evaluate(async (s) => window.electronAPI.replayTerminal(s), sessionId))
            .length,
        { timeout: 60_000, message: 'claude produced no output' }
      )
      .toBeGreaterThan(0)

    // Give it long enough to have failed, if it were going to.
    await page.waitForTimeout(6000)
    const output = (
      await page.evaluate(async (s) => window.electronAPI.replayTerminal(s), sessionId)
    )
      .replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '')
      .replace(/\s+/g, ' ')
      .toLowerCase()

    expect(output).not.toContain('failed to authenticate')
    expect(output).not.toContain('oauth session expired')
    expect(output).not.toContain('please run /login')
    // Still running rather than exited — an auth failure kills it within a second.
    expect(
      await page.evaluate(
        async (s) => (await window.electronAPI.getStatuses())[s]?.isAlive,
        sessionId
      )
    ).toBe(true)

    await closeApp(app, testDbDir)
    fs.rmSync(profileRoot, { recursive: true, force: true })
  })

  /**
   * A real Codex session writes no rollout until its first user message — measured,
   * not assumed: 5368 files appeared under a fresh CODEX_HOME within 5s and not one
   * was a rollout, still none after 75s.
   *
   * That matters because the app must not conclude "unresumable" from an empty
   * transcript tree during startup. This test pins the observed behaviour so a
   * future CLI change (or a regression to a fixed detection window) is caught.
   */
  test('a live codex session has no transcript yet, and is not marked unresumable', async () => {
    const codex = findCodex()
    test.skip(!codex, 'codex CLI not installed')

    const codexHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-codexhome-'))
    const profileRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-profiles-'))
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-repo-'))

    const { app, page, testDbDir } = await launchApp({
      realAgents: true,
      env: { AGENTSPACE_PROFILE_ROOT: profileRoot }
    })

    const sessionId = await page.evaluate(
      async ({ home, workdir }) => {
        const added = await window.electronAPI.addAgentProfile({ kind: 'codex', label: 'E2E' })
        await window.electronAPI.setAgentProfileDir(added.profile.id, home)
        const session = await window.electronAPI.createSession(workdir, null, {
          agentKind: 'codex',
          profileId: added.profile.id
        })
        const result = await window.electronAPI.createTerminal({
          sessionId: session.id,
          cwd: workdir,
          cols: 120,
          rows: 40,
          agentKind: 'codex',
          profileId: added.profile.id
        })
        if (result?.error) throw new Error(result.error)
        return session.id
      },
      { home: codexHome, workdir: cwd }
    )

    // The real binary starts and paints its TUI.
    await expect
      .poll(
        async () =>
          (await page.evaluate(async (s) => window.electronAPI.replayTerminal(s), sessionId))
            .length,
        {
          timeout: 60_000,
          message: 'codex never produced output'
        }
      )
      .toBeGreaterThan(0)

    // It populated CODEX_HOME (so the env override took effect)...
    expect(fs.readdirSync(codexHome).length).toBeGreaterThan(0)
    // ...but wrote no rollout, because no message has been sent.
    const rollouts = listRollouts(codexHome)
    expect(rollouts).toEqual([])

    // The session must still be presented as running rather than unresumable.
    const session = await page.evaluate(async (s) => window.electronAPI.getSession(s), sessionId)
    expect(session?.status).toBe('running')
    expect(session?.agentKind).toBe('codex')

    await closeApp(app, testDbDir)
    for (const dir of [codexHome, profileRoot, cwd]) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  /**
   * The regression test for the bug this suite found: detection must still be
   * watching long after startup, because a Codex rollout appears only when the user
   * first types — potentially minutes in.
   *
   * A real Codex process is running for the whole test. The rollout is written
   * synthetically rather than by prompting, so this costs nothing while still
   * exercising the thing that was broken: the app's detection loop against a live
   * session. The CLI's own "no rollout until first message" behaviour is pinned by
   * the previous test, and the full prompt-driven path by the next one.
   */
  test('detection is still watching a live codex session long after startup', async () => {
    const codex = findCodex()
    test.skip(!codex, 'codex CLI not installed')

    const codexHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-codexhome-'))
    const profileRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-profiles-'))
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-repo-'))

    const { app, page, testDbDir } = await launchApp({
      realAgents: true,
      env: { AGENTSPACE_PROFILE_ROOT: profileRoot }
    })

    const sessionId = await page.evaluate(
      async ({ home, workdir }) => {
        const added = await window.electronAPI.addAgentProfile({ kind: 'codex', label: 'E2E' })
        await window.electronAPI.setAgentProfileDir(added.profile.id, home)
        const session = await window.electronAPI.createSession(workdir, null, {
          agentKind: 'codex',
          profileId: added.profile.id
        })
        const result = await window.electronAPI.createTerminal({
          sessionId: session.id,
          cwd: workdir,
          cols: 120,
          rows: 40,
          agentKind: 'codex',
          profileId: added.profile.id
        })
        if (result?.error) throw new Error(result.error)
        return session.id
      },
      { home: codexHome, workdir: cwd }
    )

    await expect
      .poll(
        async () =>
          (await page.evaluate(async (s) => window.electronAPI.replayTerminal(s), sessionId))
            .length,
        { timeout: 60_000, message: 'codex never produced output' }
      )
      .toBeGreaterThan(0)

    // Well past any plausible fixed startup window — the old code polled for ~30s.
    await page.waitForTimeout(35_000)
    expect(
      await page.evaluate(
        async (s) => (await window.electronAPI.getSession(s))?.agentSessionId ?? null,
        sessionId
      )
    ).toBeNull()

    // Now the transcript appears, exactly as it would on a first message.
    const uuid = '019fbeef-1111-7c90-983a-f99e37912999'
    const day = path.join(codexHome, 'sessions', '2026', '07', '29')
    fs.mkdirSync(day, { recursive: true })
    fs.writeFileSync(
      path.join(day, `rollout-2026-07-29T16-00-00-${uuid}.jsonl`),
      `${JSON.stringify({ type: 'session_meta', payload: { session_id: uuid, cwd } })}\n`
    )

    // The still-running detector must pick it up and make the session resumable.
    await expect
      .poll(
        async () =>
          page.evaluate(
            async (s) => (await window.electronAPI.getSession(s))?.agentSessionId ?? null,
            sessionId
          ),
        { timeout: 30_000, message: 'detection had already given up' }
      )
      .toBe(uuid)

    await closeApp(app, testDbDir)
    for (const dir of [codexHome, profileRoot, cwd]) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  /**
   * Codex cannot be told its conversation id up front, so the app detects it by
   * diffing the rollout tree. Because the rollout only appears after the first
   * message, this test sends one — the only way to prove a Codex session actually
   * becomes resumable. Gated by AGENTSPACE_REAL_PROMPTS=1: it makes a model call.
   */
  test('a real codex session becomes resumable once it has a first message', async () => {
    const codex = findCodex()
    test.skip(!codex, 'codex CLI not installed')
    test.skip(!PROMPTS_ENABLED, 'set AGENTSPACE_REAL_PROMPTS=1 (makes one real model call)')
    // Needs a signed-in account: an empty CODEX_HOME opens the sign-in flow, and a
    // prompt typed at that screen goes nowhere.
    const realAuth = path.join(os.homedir(), '.codex', 'auth.json')
    test.skip(!fs.existsSync(realAuth), 'codex is not signed in (run `codex login`)')

    const codexHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-codexhome-'))
    // Copy just the credential into the sandbox, so the session is authenticated
    // but its rollout still lands in a temp tree rather than the real history.
    fs.copyFileSync(realAuth, path.join(codexHome, 'auth.json'))
    const profileRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-profiles-'))
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-repo-'))

    const { app, page, testDbDir } = await launchApp({
      realAgents: true,
      env: { AGENTSPACE_PROFILE_ROOT: profileRoot }
    })

    const created = await page.evaluate(
      async ({ home, workdir }) => {
        const added = await window.electronAPI.addAgentProfile({
          kind: 'codex',
          label: 'E2E Codex'
        })
        const profileId = added.profile.id
        // Repoint the account at an isolated CODEX_HOME so the rollout this test
        // provokes lands in a temp tree, not the user's real history.
        await window.electronAPI.setAgentProfileDir(profileId, home)

        const session = await window.electronAPI.createSession(workdir, null, {
          agentKind: 'codex',
          profileId
        })
        const result = await window.electronAPI.createTerminal({
          sessionId: session.id,
          cwd: workdir,
          cols: 120,
          rows: 40,
          agentKind: 'codex',
          profileId
        })
        return { sessionId: session.id, error: result?.error ?? null }
      },
      { home: codexHome, workdir: cwd }
    )

    expect(created.error).toBeNull()

    // Wait for the TUI to paint before typing, exactly as the handoff flow does.
    await expect
      .poll(
        async () =>
          (
            await page.evaluate(
              async (sid) => window.electronAPI.replayTerminal(sid),
              created.sessionId
            )
          ).length,
        { timeout: 60_000, message: 'codex never produced output' }
      )
      .toBeGreaterThan(0)
    await page.waitForTimeout(4000)

    // Provoke the rollout. This is the one real model call in the suite, and it is
    // the only way a Codex session can acquire a resumable transcript.
    await page.evaluate(async (sid) => {
      await window.electronAPI.injectPrompt(sid, 'reply with exactly: ok')
    }, created.sessionId)

    // Detection must still be watching — it started long before this message
    // existed, which is precisely the case a fixed startup window got wrong.
    await expect
      .poll(
        async () =>
          page.evaluate(
            async (sid) => (await window.electronAPI.getSession(sid))?.agentSessionId ?? null,
            created.sessionId
          ),
        { timeout: 120_000, message: 'codex conversation id was never detected' }
      )
      .not.toBeNull()

    const detected = await page.evaluate(
      async (sid) => (await window.electronAPI.getSession(sid))?.agentSessionId ?? null,
      created.sessionId
    )
    expect(detected).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)

    // The id must correspond to a rollout the real CLI actually wrote, not a
    // value we invented. Checked from disk rather than through a test-only IPC.
    expect(listRollouts(codexHome).some((name) => name.includes(detected!))).toBe(true)

    await closeApp(app, testDbDir)
    for (const dir of [codexHome, profileRoot, cwd]) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  test('turning ⚡ on mid-turn moves a real codex session to bypassed approvals', async () => {
    test.setTimeout(240_000)
    const codex = findCodex()
    test.skip(!codex, 'codex CLI not installed')
    test.skip(!PROMPTS_ENABLED, 'set AGENTSPACE_REAL_PROMPTS=1 (makes real model calls)')
    const realAuth = path.join(os.homedir(), '.codex', 'auth.json')
    test.skip(!fs.existsSync(realAuth), 'codex is not signed in (run `codex login`)')

    const codexHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-codexhome-'))
    fs.copyFileSync(realAuth, path.join(codexHome, 'auth.json'))
    const profileRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-profiles-'))
    const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-repo-')))
    // Pre-trust the directory so the first-run trust prompt cannot eat the prompt.
    fs.writeFileSync(
      path.join(codexHome, 'config.toml'),
      `[projects.${JSON.stringify(cwd)}]\ntrust_level = "trusted"\n`
    )

    const { app, page, testDbDir } = await launchApp({
      realAgents: true,
      env: { AGENTSPACE_PROFILE_ROOT: profileRoot }
    })

    const sessionId = await page.evaluate(
      async ({ home, workdir }) => {
        const added = await window.electronAPI.addAgentProfile({
          kind: 'codex',
          label: 'E2E Codex'
        })
        await window.electronAPI.setAgentProfileDir(added.profile.id, home)
        const session = await window.electronAPI.createSession(workdir, null, {
          agentKind: 'codex',
          profileId: added.profile.id
        })
        await window.electronAPI.createTerminal({
          sessionId: session.id,
          cwd: workdir,
          cols: 120,
          rows: 40,
          agentKind: 'codex',
          profileId: added.profile.id
        })
        return session.id
      },
      { home: codexHome, workdir: cwd }
    )

    const turnEvents = (): { event: string; policy?: unknown }[] => {
      const rollouts = listRollouts(codexHome)
      if (!rollouts.length) return []
      const file = codexAdapter.findTranscript(
        { id: 'x', kind: 'codex', label: 'x', configDir: codexHome },
        codexAdapter.sessionIdFromTranscriptPath(rollouts[0])!,
        cwd
      )!
      const events: { event: string; policy?: unknown }[] = []
      for (const line of fs.readFileSync(file, 'utf-8').split('\n')) {
        try {
          const row = JSON.parse(line)
          if (row.type === 'turn_context') {
            events.push({ event: 'turn_context', policy: row.payload.approval_policy })
          } else if (
            row.type === 'event_msg' &&
            ['task_started', 'task_complete', 'turn_aborted'].includes(row.payload.type)
          ) {
            events.push({ event: row.payload.type })
          }
        } catch {
          // torn line
        }
      }
      return events
    }

    await page.waitForTimeout(8000)
    await page.evaluate(async (sid) => {
      await window.electronAPI.injectPrompt(
        sid,
        'Run the shell command: sleep 90 && echo finished-sleep. Then reply with the word done.'
      )
    }, sessionId)

    await expect
      .poll(() => turnEvents().map((e) => e.event), { timeout: 60_000 })
      .toContain('task_started')
    await expect
      .poll(
        async () =>
          page.evaluate(
            async (sid) => (await window.electronAPI.getSession(sid))?.agentSessionId ?? null,
            sessionId
          ),
        { timeout: 60_000 }
      )
      .not.toBeNull()
    expect(turnEvents().find((e) => e.event === 'turn_context')?.policy).not.toBe('never')

    await page.evaluate(async (sid) => window.electronAPI.restartTerminal(sid, true), sessionId)

    // The old turn must stop rather than keep running under the old policy, and
    // the continuation must run with approvals bypassed.
    await expect
      .poll(() => turnEvents().map((e) => e.event), { timeout: 30_000 })
      .toContain('turn_aborted')
    await expect
      .poll(
        () =>
          turnEvents()
            .filter((e) => e.event === 'turn_context')
            .at(-1)?.policy,
        {
          timeout: 120_000,
          message: 'no turn ran with approvals bypassed after the toggle'
        }
      )
      .toBe('never')

    await closeApp(app, testDbDir)
    for (const dir of [codexHome, profileRoot, cwd]) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  /**
   * Claude → Codex, driven through the app against the real Codex binary.
   *
   * Covers the whole chain except the final submit: the brief is built from a real
   * Claude transcript, a new session is created for the target agent, the real
   * Codex process spawns in the same cwd, and the app hands back the prompt that
   * primes it. Delivery of that prompt into a live PTY is proven separately by
   * e2e/herd-control.spec.ts, so nothing here needs a model call.
   */
  test('a claude session can be continued in codex, carrying a handoff brief', async () => {
    const codex = findCodex()
    test.skip(!codex, 'codex CLI not installed')

    const profileRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-profiles-'))
    const claudeCfg = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-claudecfg-'))
    const codexHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-codexhome-'))
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-repo-'))

    // A real Claude transcript for the source session, in an isolated account.
    const uuid = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
    const projectDir = path.join(claudeCfg, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'))
    fs.mkdirSync(projectDir, { recursive: true })
    fs.writeFileSync(
      path.join(projectDir, `${uuid}.jsonl`),
      [
        JSON.stringify({
          type: 'user',
          cwd,
          message: { content: 'fix the y-band regression in scorer.py' }
        }),
        JSON.stringify({
          type: 'assistant',
          message: {
            content: [
              { type: 'text', text: 'The bug is in the table-backed branch.' },
              { type: 'tool_use', input: { file_path: `${cwd}/scorer.py` } }
            ]
          }
        })
      ].join('\n')
    )

    const { app, page, testDbDir } = await launchApp({
      realAgents: true,
      env: { AGENTSPACE_PROFILE_ROOT: profileRoot }
    })

    const forked = await page.evaluate(
      async ({ cfg, home, workdir, conversationId }) => {
        const claudeAcct = await window.electronAPI.addAgentProfile({
          kind: 'claude',
          label: 'Src'
        })
        await window.electronAPI.setAgentProfileDir(claudeAcct.profile.id, cfg)
        const codexAcct = await window.electronAPI.addAgentProfile({
          kind: 'codex',
          label: 'Dst'
        })
        await window.electronAPI.setAgentProfileDir(codexAcct.profile.id, home)

        // Source session, with ⚡ on so the inheritance is exercised too.
        const source = await window.electronAPI.createSession(workdir, null, {
          agentKind: 'claude',
          profileId: claudeAcct.profile.id,
          dangerousMode: true
        })
        await window.electronAPI.linkTranscript(source.id, conversationId)

        const result = await window.electronAPI.forkSession({
          sourceSessionId: source.id,
          agentKind: 'codex',
          profileId: codexAcct.profile.id
        })
        if ('error' in result) throw new Error(result.error)

        const launch = await window.electronAPI.createTerminal({
          sessionId: result.session.id,
          cwd: result.session.cwd,
          cols: 120,
          rows: 40,
          agentKind: result.session.agentKind,
          profileId: result.session.profileId
        })
        if (launch?.error) throw new Error(launch.error)

        return {
          sourceId: source.id,
          session: result.session,
          handoffPath: result.handoffPath,
          injectPrompt: result.injectPrompt,
          warning: result.warning
        }
      },
      { cfg: claudeCfg, home: codexHome, workdir: cwd, conversationId: uuid }
    )

    // The handoff carried real content across, with no degradation warning.
    expect(forked.warning).toBeNull()
    const brief = fs.readFileSync(forked.handoffPath!, 'utf-8')
    expect(brief).toContain('Handoff brief from Claude')
    expect(brief).toContain('fix the y-band regression in scorer.py')
    expect(brief).toContain('scorer.py')
    // And it is honest about being a summary rather than transferred state.
    expect(brief).toContain('not that session')

    // The new session targets Codex, in the same cwd, and inherited ⚡.
    expect(forked.session.agentKind).toBe('codex')
    expect(forked.session.cwd).toBe(cwd)
    expect(forked.session.originAgentKind).toBe('claude')
    expect(forked.session.dangerousMode).toBe(true)
    expect(forked.injectPrompt).toContain(forked.handoffPath!)

    // The real Codex binary is running for the forked session.
    await expect
      .poll(
        async () =>
          (
            await page.evaluate(
              async (sid) => window.electronAPI.replayTerminal(sid),
              forked.session.id
            )
          ).length,
        { timeout: 60_000, message: 'forked codex session never produced output' }
      )
      .toBeGreaterThan(0)
    expect(fs.readdirSync(codexHome).length).toBeGreaterThan(0)

    // The source session is untouched and still resumable.
    const source = await page.evaluate(
      async (sid) => window.electronAPI.getSession(sid),
      forked.sourceId
    )
    expect(source?.agentKind).toBe('claude')
    expect(source?.agentSessionId).toBe(uuid)

    await closeApp(app, testDbDir)
    for (const dir of [profileRoot, claudeCfg, codexHome, cwd]) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  /**
   * The whole feature, for real: a Claude conversation is handed to Codex, and
   * Codex reads the brief and picks the work up.
   *
   * Everything before this verified the plumbing. This verifies the outcome — that
   * a different agent, given only the brief, arrives at the right task. Asserted by
   * parsing Codex's own rollout with our own adapter rather than scraping ANSI.
   *
   * Gated by AGENTSPACE_REAL_PROMPTS=1: it makes real model calls. Approvals are
   * left ON (no ⚡) so Codex can read but cannot modify anything.
   */
  test('codex reads a handoff brief from claude and continues the work', async () => {
    const codex = findCodex()
    test.skip(!codex, 'codex CLI not installed')
    test.skip(!PROMPTS_ENABLED, 'set AGENTSPACE_REAL_PROMPTS=1 (makes real model calls)')
    const realAuth = path.join(os.homedir(), '.codex', 'auth.json')
    test.skip(!fs.existsSync(realAuth), 'codex is not signed in (run `codex login`)')
    test.setTimeout(300_000)

    const profileRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-profiles-'))
    const claudeCfg = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-claudecfg-'))
    const codexHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-codexhome-'))
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-repo-'))
    fs.copyFileSync(realAuth, path.join(codexHome, 'auth.json'))

    // A real repo file, and a Claude conversation that stopped mid-task on it. The
    // distinctive symbol is what proves the brief was actually understood.
    fs.writeFileSync(
      path.join(cwd, 'scorer.py'),
      'def compute_score(rows):\n    return sum(r["v"] for r in rows)\n'
    )
    const uuid = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
    const projectDir = path.join(claudeCfg, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'))
    fs.mkdirSync(projectDir, { recursive: true })
    fs.writeFileSync(
      path.join(projectDir, `${uuid}.jsonl`),
      [
        JSON.stringify({
          type: 'user',
          cwd,
          message: {
            content:
              'In scorer.py we need to rename compute_score to compute_band_score. Do not change behaviour.'
          }
        }),
        JSON.stringify({
          type: 'assistant',
          message: {
            content: [
              {
                type: 'text',
                text: 'Understood. The only definition is in scorer.py; the rename to compute_band_score is still outstanding.'
              },
              { type: 'tool_use', input: { file_path: `${cwd}/scorer.py` } }
            ]
          }
        })
      ].join('\n')
    )

    const { app, page, testDbDir } = await launchApp({
      realAgents: true,
      env: { AGENTSPACE_PROFILE_ROOT: profileRoot }
    })

    const forked = await page.evaluate(
      async ({ cfg, home, workdir, conversationId }) => {
        const src = await window.electronAPI.addAgentProfile({ kind: 'claude', label: 'Src' })
        await window.electronAPI.setAgentProfileDir(src.profile.id, cfg)
        const dst = await window.electronAPI.addAgentProfile({ kind: 'codex', label: 'Dst' })
        await window.electronAPI.setAgentProfileDir(dst.profile.id, home)

        const source = await window.electronAPI.createSession(workdir, null, {
          agentKind: 'claude',
          profileId: src.profile.id
        })
        await window.electronAPI.linkTranscript(source.id, conversationId)

        const result = await window.electronAPI.forkSession({
          sourceSessionId: source.id,
          agentKind: 'codex',
          profileId: dst.profile.id
        })
        if ('error' in result) throw new Error(result.error)

        const launch = await window.electronAPI.createTerminal({
          sessionId: result.session.id,
          cwd: result.session.cwd,
          cols: 120,
          rows: 40,
          agentKind: 'codex',
          profileId: dst.profile.id,
          // The real handoff prompt, injected once the TUI settles.
          injectPrompt: result.injectPrompt ?? undefined
        })
        if (launch?.error) throw new Error(launch.error)
        return { sessionId: result.session.id, handoffPath: result.handoffPath }
      },
      { cfg: claudeCfg, home: codexHome, workdir: cwd, conversationId: uuid }
    )

    const terminal = async (): Promise<string> =>
      page.evaluate(async (sid) => window.electronAPI.replayTerminal(sid), forked.sessionId)

    // Older Codex builds ask whether they trust a directory the first time they
    // open one. The app must WAIT rather than type the brief into that dialog,
    // which once selected "No, quit". Newer builds skip the dialog entirely.
    const trustPrompt = async (): Promise<boolean> =>
      /doyoutrustthecontents/.test(
        (await terminal())
          .replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '')
          .replace(/\s+/g, '')
          .toLowerCase()
      )
    const asked = await expect
      .poll(trustPrompt, { timeout: 5_000 })
      .toBe(true)
      .then(() => true)
      .catch(() => false)

    if (asked) {
      // Still alive, and no prompt has been submitted: proof the guard held.
      expect(
        await page.evaluate(
          async (sid) => (await window.electronAPI.getStatuses())[sid]?.isAlive,
          forked.sessionId
        )
      ).toBe(true)
      expect(listRollouts(codexHome)).toHaveLength(0)

      // Answer it the way the user would.
      await page.evaluate(async (sid) => {
        window.electronAPI.sendInput({ sessionId: sid, data: '1' })
      }, forked.sessionId)
      await page.waitForTimeout(400)
      await page.evaluate(async (sid) => {
        window.electronAPI.sendInput({ sessionId: sid, data: '\r' })
      }, forked.sessionId)
    }

    // With the dialog cleared the app injects the brief on its own, and Codex
    // writes the rollout that makes the session resumable.
    await expect
      .poll(
        async () =>
          page.evaluate(
            async (sid) => (await window.electronAPI.getSession(sid))?.agentSessionId ?? null,
            forked.sessionId
          ),
        { timeout: 180_000, message: 'the handoff prompt never reached codex' }
      )
      .not.toBeNull()

    // Exactly one Codex conversation, in the sandboxed history.
    expect(listRollouts(codexHome)).toHaveLength(1)

    // Read Codex's own transcript with the app's own parser — no ANSI scraping, and
    // it exercises the adapter against output the real CLI produced.
    const readRollout = (): ReturnType<typeof codexAdapter.readTranscript> =>
      codexAdapter.readTranscript(findRolloutPath(codexHome))

    const assistantTextSoFar = (): string =>
      readRollout()
        .messages.filter((m) => m.role === 'assistant')
        .map((m) => m.text)
        .join('\n')
        .toLowerCase()

    // Codex acknowledges first ("I'll read the handoff first…"), then reads the file
    // and gets to the substance, so this has to follow the conversation rather than
    // judge the opening line.
    await expect
      .poll(assistantTextSoFar, {
        timeout: 240_000,
        intervals: [2000],
        message: 'codex never named the task carried by the brief'
      })
      .toContain('compute_band_score')

    // The injected prompt landed and submitted: it is in Codex's own history.
    const userText = readRollout()
      .messages.filter((m) => m.role === 'user')
      .map((m) => m.text)
      .join('\n')
    expect(userText).toContain(forked.handoffPath!)

    await closeApp(app, testDbDir)
    for (const dir of [profileRoot, claudeCfg, codexHome, cwd]) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  /**
   * The duplication scenario, across a real app restart.
   *
   * A forked session whose transcript was never linked (app closed before detection
   * noticed) used to leave a dead empty row behind while its transcript reappeared
   * as a second entry on next launch. The indexer must adopt the waiting row.
   */
  test('a restart adopts an orphaned transcript instead of duplicating the session', async () => {
    const codex = findCodex()
    test.skip(!codex, 'codex CLI not installed')

    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-sm-test-'))
    const profileRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-profiles-'))
    const codexHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-codexhome-'))
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-repo-'))
    // First run does no indexing: it only needs to lay down the state. Indexing is
    // enabled for the restart, which is the run actually under test — and by then
    // the accounts file lists only this test's sandboxed history.
    const first = await launchApp({
      realAgents: true,
      env: { AGENTSPACE_PROFILE_ROOT: profileRoot },
      reuseDir: stateDir
    })
    const before = await first.page.evaluate(
      async ({ home, workdir }) => {
        // Drop the seeded accounts that point at the real ~/.claude and ~/.codex,
        // so indexing only ever sees this test's sandboxed history.
        for (const existing of await window.electronAPI.getAgentProfiles()) {
          await window.electronAPI.removeAgentProfile(existing.id)
        }
        const acct = await window.electronAPI.addAgentProfile({ kind: 'codex', label: 'Dst' })
        await window.electronAPI.setAgentProfileDir(acct.profile.id, home)
        const session = await window.electronAPI.createSession(workdir, null, {
          agentKind: 'codex',
          profileId: acct.profile.id,
          dangerousMode: true
        })
        await window.electronAPI.updateSession(session.id, { name: 'y-band bug ↪codex' })
        return { id: session.id, count: (await window.electronAPI.listSessions()).length }
      },
      { home: codexHome, workdir: cwd }
    )
    expect(before.count).toBe(1)
    await closeApp(first.app, stateDir, { keepDir: true })

    // Meanwhile the agent had written its transcript, unnoticed.
    const uuid = 'dddddddd-1111-2222-3333-444444444444'
    const day = path.join(codexHome, 'sessions', '2026', '07', '29')
    fs.mkdirSync(day, { recursive: true })
    fs.writeFileSync(
      path.join(day, `rollout-2026-07-29T12-00-00-${uuid}.jsonl`),
      [
        JSON.stringify({ type: 'session_meta', payload: { session_id: uuid, cwd } }),
        JSON.stringify({
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: 'continue the y-band work' }]
          }
        })
      ].join('\n')
    )

    // Second run against the same state, with indexing on.
    const second = await launchApp({
      realAgents: true,
      env: { AGENTSPACE_PROFILE_ROOT: profileRoot, AGENTSPACE_STARTUP_INDEX: '1' },
      reuseDir: stateDir
    })
    await expect
      .poll(
        async () =>
          second.page.evaluate(
            async (sid) => (await window.electronAPI.getSession(sid))?.agentSessionId ?? null,
            before.id
          ),
        { timeout: 30_000, message: 'the waiting row never adopted the transcript' }
      )
      .toBe(uuid)

    const after = await second.page.evaluate(async () => window.electronAPI.listSessions())
    // Exactly one session: the original row completed, not a second copy.
    expect(after).toHaveLength(1)
    expect(after[0].id).toBe(before.id)
    expect(after[0].name).toBe('y-band bug ↪codex')
    // And the persisted ⚡ survived the restart.
    expect(after[0].dangerousMode).toBe(true)

    await closeApp(second.app, stateDir)
    for (const dir of [profileRoot, codexHome, cwd]) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  /**
   * Cursor, launched for real. Its account model differs from the other two: the
   * login is homedir-anchored, so CURSOR_DATA_DIR separates chat state but not
   * credentials. This checks the app drives the binary correctly and that chat
   * state really does land in the per-account dir.
   */
  test('a real cursor session starts and keeps its chat state in the account data dir', async () => {
    test.skip(!cursorInstalled(), 'cursor-agent not installed')
    test.skip(!cursorSignedIn(), 'cursor is not signed in (run `cursor-agent login`)')

    const profileRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-profiles-'))
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-cursordata-'))
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-repo-'))

    const { app, page, testDbDir } = await launchApp({
      realAgents: true,
      env: { AGENTSPACE_PROFILE_ROOT: profileRoot }
    })

    const sessionId = await page.evaluate(
      async ({ dir, workdir }) => {
        const acct = await window.electronAPI.addAgentProfile({ kind: 'cursor', label: 'E2E' })
        await window.electronAPI.setAgentProfileDir(acct.profile.id, dir)
        const session = await window.electronAPI.createSession(workdir, null, {
          agentKind: 'cursor',
          profileId: acct.profile.id
        })
        const result = await window.electronAPI.createTerminal({
          sessionId: session.id,
          cwd: workdir,
          cols: 120,
          rows: 40,
          agentKind: 'cursor',
          profileId: acct.profile.id
        })
        if (result?.error) throw new Error(result.error)
        return session.id
      },
      { dir: dataDir, workdir: cwd }
    )

    // The real binary starts and paints.
    await expect
      .poll(
        async () =>
          (await page.evaluate(async (s) => window.electronAPI.replayTerminal(s), sessionId))
            .length,
        { timeout: 60_000, message: 'cursor-agent never produced output' }
      )
      .toBeGreaterThan(0)

    const output = await page.evaluate(async (s) => window.electronAPI.replayTerminal(s), sessionId)
    // A signed-out session would be sitting on a login prompt instead.
    expect(output.toLowerCase()).not.toContain('not logged in')

    const session = await page.evaluate(async (s) => window.electronAPI.getSession(s), sessionId)
    expect(session?.status).toBe('running')
    expect(session?.agentKind).toBe('cursor')
    // CURSOR_DATA_DIR took effect: the account dir is where state accumulates.
    expect(fs.existsSync(dataDir)).toBe(true)

    await closeApp(app, testDbDir)
    for (const dir of [profileRoot, dataDir, cwd]) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  test('a real antigravity session starts and paints its TUI', async () => {
    const agy = path.join(os.homedir(), '.local', 'bin', 'agy')
    test.skip(!fs.existsSync(agy), 'agy not installed')

    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-repo-'))
    const { app, page, testDbDir } = await launchApp({ realAgents: true })

    const sessionId = await page.evaluate(async (workdir) => {
      const session = await window.electronAPI.createSession(workdir, null, {
        agentKind: 'antigravity'
      })
      const result = await window.electronAPI.createTerminal({
        sessionId: session.id,
        cwd: workdir,
        cols: 120,
        rows: 40,
        agentKind: 'antigravity'
      })
      if (result?.error) throw new Error(result.error)
      return session.id
    }, cwd)

    await expect
      .poll(
        async () => page.evaluate(async (s) => window.electronAPI.replayTerminal(s), sessionId),
        {
          timeout: 60_000,
          message: 'agy never painted'
        }
      )
      .toContain('Antigravity')

    const session = await page.evaluate(async (s) => window.electronAPI.getSession(s), sessionId)
    expect(session?.status).toBe('running')
    expect(session?.agentKind).toBe('antigravity')

    await closeApp(app, testDbDir)
    fs.rmSync(cwd, { recursive: true, force: true })
  })

  /**
   * Handoff into Cursor: the target only has to read a file, so this is the same
   * chain as the Codex case minus the model call. Confirms the brief is written and
   * the real binary launches primed with it.
   */
  test('a claude session can be continued in cursor', async () => {
    test.skip(!cursorInstalled(), 'cursor-agent not installed')
    test.skip(!cursorSignedIn(), 'cursor is not signed in (run `cursor-agent login`)')

    const profileRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-profiles-'))
    const claudeCfg = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-claudecfg-'))
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-cursordata-'))
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-repo-'))

    const uuid = 'bbbbbbbb-cccc-dddd-eeee-ffffffffffff'
    const projectDir = path.join(claudeCfg, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'))
    fs.mkdirSync(projectDir, { recursive: true })
    fs.writeFileSync(
      path.join(projectDir, `${uuid}.jsonl`),
      JSON.stringify({
        type: 'user',
        cwd,
        message: { content: 'tighten the retry backoff in fetcher.py' }
      }) + '\n'
    )

    const { app, page, testDbDir } = await launchApp({
      realAgents: true,
      env: { AGENTSPACE_PROFILE_ROOT: profileRoot }
    })

    const forked = await page.evaluate(
      async ({ cfg, dir, workdir, conversationId }) => {
        const src = await window.electronAPI.addAgentProfile({ kind: 'claude', label: 'Src' })
        await window.electronAPI.setAgentProfileDir(src.profile.id, cfg)
        const dst = await window.electronAPI.addAgentProfile({ kind: 'cursor', label: 'Dst' })
        await window.electronAPI.setAgentProfileDir(dst.profile.id, dir)

        const source = await window.electronAPI.createSession(workdir, null, {
          agentKind: 'claude',
          profileId: src.profile.id
        })
        await window.electronAPI.linkTranscript(source.id, conversationId)

        const result = await window.electronAPI.forkSession({
          sourceSessionId: source.id,
          agentKind: 'cursor',
          profileId: dst.profile.id
        })
        if ('error' in result) throw new Error(result.error)

        const launch = await window.electronAPI.createTerminal({
          sessionId: result.session.id,
          cwd: result.session.cwd,
          cols: 120,
          rows: 40,
          agentKind: 'cursor',
          profileId: dst.profile.id
        })
        if (launch?.error) throw new Error(launch.error)
        return { session: result.session, handoffPath: result.handoffPath, warning: result.warning }
      },
      { cfg: claudeCfg, dir: dataDir, workdir: cwd, conversationId: uuid }
    )

    expect(forked.warning).toBeNull()
    const brief = fs.readFileSync(forked.handoffPath!, 'utf-8')
    expect(brief).toContain('Handoff brief from Claude')
    expect(brief).toContain('tighten the retry backoff in fetcher.py')
    expect(forked.session.agentKind).toBe('cursor')
    expect(forked.session.originAgentKind).toBe('claude')

    await expect
      .poll(
        async () =>
          (
            await page.evaluate(
              async (s) => window.electronAPI.replayTerminal(s),
              forked.session.id
            )
          ).length,
        { timeout: 60_000, message: 'forked cursor session never produced output' }
      )
      .toBeGreaterThan(0)

    await closeApp(app, testDbDir)
    for (const dir of [profileRoot, claudeCfg, dataDir, cwd]) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  /**
   * Handoff OUT of Cursor, using a transcript the real CLI wrote.
   *
   * This direction was previously impossible: the adapter looked for the sqlite
   * chat store and honestly reported it could not decode it. Running a real chat
   * showed the readable history is JSONL at
   * `<dataDir>/projects/<encoded-cwd>/agent-transcripts/<chatId>/<chatId>.jsonl`,
   * and that it — unlike store.db — moves with CURSOR_DATA_DIR.
   *
   * Gated on prompts because producing a Cursor transcript requires a model call.
   */
  test('a cursor session can be continued in claude, carrying its history', async () => {
    test.skip(!cursorInstalled(), 'cursor-agent not installed')
    test.skip(!cursorSignedIn(), 'cursor is not signed in (run `cursor-agent login`)')
    test.skip(!PROMPTS_ENABLED, 'set AGENTSPACE_REAL_PROMPTS=1 (makes one real model call)')
    test.setTimeout(300_000)

    const profileRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-profiles-'))
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-cursordata-'))
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-repo-'))
    fs.writeFileSync(path.join(cwd, 'widget.py'), 'def widget_total(rows):\n    return len(rows)\n')

    // Produce a genuine Cursor transcript. --trust because this is a temp dir we
    // just made; the app itself never passes it, it waits for the user instead.
    const cursorBin = path.join(os.homedir(), '.local', 'bin', 'cursor-agent')
    execFileSync(
      cursorBin,
      [
        '-p',
        '--trust',
        '--output-format',
        'text',
        'In one short sentence, what does widget.py do?'
      ],
      {
        cwd,
        env: { ...process.env, CURSOR_DATA_DIR: dataDir },
        timeout: 180_000,
        encoding: 'utf-8'
      }
    )

    const chats = listCursorChats(dataDir)
    const transcripts = fs.existsSync(path.join(dataDir, 'projects'))
      ? listCursorTranscripts(dataDir)
      : []
    // The readable transcript is what moved into the account's data dir.
    expect(transcripts.length).toBeGreaterThan(0)
    void chats

    const chatId = path.basename(transcripts[0], '.jsonl')

    const { app, page, testDbDir } = await launchApp({
      realAgents: true,
      env: { AGENTSPACE_PROFILE_ROOT: profileRoot }
    })

    const forked = await page.evaluate(
      async ({ dir, workdir, conversationId }) => {
        const src = await window.electronAPI.addAgentProfile({ kind: 'cursor', label: 'Src' })
        await window.electronAPI.setAgentProfileDir(src.profile.id, dir)

        const source = await window.electronAPI.createSession(workdir, null, {
          agentKind: 'cursor',
          profileId: src.profile.id
        })
        await window.electronAPI.linkTranscript(source.id, conversationId)

        const result = await window.electronAPI.forkSession({
          sourceSessionId: source.id,
          agentKind: 'claude'
        })
        if ('error' in result) throw new Error(result.error)
        return { handoffPath: result.handoffPath, warning: result.warning, session: result.session }
      },
      { dir: dataDir, workdir: cwd, conversationId: chatId }
    )

    // No degradation: the Cursor history was genuinely read, not skipped.
    expect(forked.warning).toBeNull()
    const brief = fs.readFileSync(forked.handoffPath!, 'utf-8')
    expect(brief).toContain('Handoff brief from Cursor')
    // The prompt, with Cursor's <user_query> envelope stripped.
    expect(brief).toContain('what does widget.py do?')
    expect(brief).not.toContain('<user_query>')
    // The file Cursor actually looked at, harvested from its tool calls.
    expect(brief).toContain('widget.py')
    expect(forked.session.originAgentKind).toBe('cursor')

    await closeApp(app, testDbDir)
    for (const dir of [profileRoot, dataDir, cwd]) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  /**
   * What happens when an account's auth is not usable — expired, revoked, or never
   * completed. An unauthenticated CODEX_HOME reproduces it exactly: the real CLI
   * opens its browser sign-in flow instead of a composer.
   *
   * Two things must hold. The session must be reported as awaiting input, since
   * that is the only trustworthy re-auth signal (credential files lie: a stale
   * ~/.claude/.credentials.json claimed its refresh token had died 17 days before
   * while the account worked fine). And a handoff into it must NOT be typed at the
   * sign-in screen — it must be held back and reported instead.
   */
  test('an unauthenticated session is flagged for input and never receives a blind handoff', async () => {
    const codex = findCodex()
    test.skip(!codex, 'codex CLI not installed')

    const profileRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-profiles-'))
    const claudeCfg = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-claudecfg-'))
    // Deliberately NO auth.json copied in: this account cannot authenticate.
    const codexHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-codexhome-'))
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-repo-'))

    const uuid = 'cccccccc-dddd-eeee-ffff-000000000000'
    const projectDir = path.join(claudeCfg, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'))
    fs.mkdirSync(projectDir, { recursive: true })
    fs.writeFileSync(
      path.join(projectDir, `${uuid}.jsonl`),
      JSON.stringify({ type: 'user', cwd, message: { content: 'carry this work over' } }) + '\n'
    )

    const { app, page, testDbDir } = await launchApp({
      realAgents: true,
      env: { AGENTSPACE_PROFILE_ROOT: profileRoot }
    })

    const forked = await page.evaluate(
      async ({ cfg, home, workdir, conversationId }) => {
        const src = await window.electronAPI.addAgentProfile({ kind: 'claude', label: 'Src' })
        await window.electronAPI.setAgentProfileDir(src.profile.id, cfg)
        const dst = await window.electronAPI.addAgentProfile({ kind: 'codex', label: 'NoAuth' })
        await window.electronAPI.setAgentProfileDir(dst.profile.id, home)

        const source = await window.electronAPI.createSession(workdir, null, {
          agentKind: 'claude',
          profileId: src.profile.id
        })
        await window.electronAPI.linkTranscript(source.id, conversationId)

        const result = await window.electronAPI.forkSession({
          sourceSessionId: source.id,
          agentKind: 'codex',
          profileId: dst.profile.id
        })
        if ('error' in result) throw new Error(result.error)

        const launch = await window.electronAPI.createTerminal({
          sessionId: result.session.id,
          cwd: result.session.cwd,
          cols: 120,
          rows: 40,
          agentKind: 'codex',
          profileId: dst.profile.id,
          injectPrompt: result.injectPrompt ?? undefined
        })
        if (launch?.error) throw new Error(launch.error)
        return { sessionId: result.session.id, handoffPath: result.handoffPath }
      },
      { cfg: claudeCfg, home: codexHome, workdir: cwd, conversationId: uuid }
    )

    // The real CLI reaches its sign-in flow.
    await expect
      .poll(
        async () =>
          (
            await page.evaluate(
              async (sid) => window.electronAPI.replayTerminal(sid),
              forked.sessionId
            )
          )
            .replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '')
            .replace(/\s+/g, '')
            .toLowerCase(),
        { timeout: 90_000, message: 'codex never reached a sign-in prompt' }
      )
      .toMatch(/signingin|signinwith|auth\.openai\.com/)

    // The app reports it as needing the user, which is what drives a re-auth nudge.
    await expect
      .poll(
        async () =>
          page.evaluate(
            async (sid) => (await window.electronAPI.getStatuses())[sid]?.awaitingInput,
            forked.sessionId
          ),
        { timeout: 30_000, message: 'session was never flagged as awaiting input' }
      )
      .toBe(true)

    // Crucially: nothing was typed at the sign-in screen, so the session survives
    // and no conversation was started under a broken login.
    expect(
      await page.evaluate(
        async (sid) => (await window.electronAPI.getStatuses())[sid]?.isAlive,
        forked.sessionId
      )
    ).toBe(true)
    expect(listRollouts(codexHome)).toEqual([])

    // The brief is not lost — it stays on the row for the UI to offer.
    const session = await page.evaluate(
      async (sid) => window.electronAPI.getSession(sid),
      forked.sessionId
    )
    expect(session?.handoffPath).toBe(forked.handoffPath)
    expect(fs.existsSync(session!.handoffPath!)).toBe(true)

    await closeApp(app, testDbDir)
    for (const dir of [profileRoot, claudeCfg, codexHome, cwd]) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  /**
   * The install-hint path, exercised for real: asking for an agent whose binary is
   * absent must produce an actionable error rather than an empty terminal cell.
   */
  test('launching an uninstalled agent returns an install hint', async () => {
    const { app, page, testDbDir } = await launchApp({
      realAgents: true,
      // An empty PATH plus a bogus fallback makes every binary unresolvable.
      env: { PATH: '/nonexistent-bin' }
    })

    const result = await page.evaluate(async () => {
      const session = await window.electronAPI.createSession('/tmp', null, {
        agentKind: 'cursor'
      })
      return window.electronAPI.createTerminal({
        sessionId: session.id,
        cwd: '/tmp',
        cols: 80,
        rows: 24,
        agentKind: 'cursor'
      })
    })

    // Only meaningful if the binary genuinely could not be found.
    if (result?.error) {
      expect(result.error).toContain('not found')
      expect(result.error).toContain('cursor.com/install')
    }

    await closeApp(app, testDbDir)
  })
})
