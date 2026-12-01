import { _electron as electron } from 'playwright'
import type { ElectronApplication, Page } from 'playwright'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'

export interface LaunchOptions {
  /**
   * Spawn the real agent CLIs instead of /bin/sh.
   *
   * Off by default: the mock keeps the suite fast, hermetic, and runnable with no
   * agent installed. Turn it on for tests that must prove the app drives a real
   * CLI — a mocked shell can never verify that Codex writes a rollout where the
   * detector looks, or that an account really is a separate login.
   */
  realAgents?: boolean
  /** Extra env for the app process (e.g. an isolated CODEX_HOME). */
  env?: Record<string, string>
  /**
   * Reuse an existing test dir instead of creating a fresh one, so a test can
   * restart the app and assert on what actually persisted — session rows, agent
   * accounts, the ⚡ flag.
   */
  reuseDir?: string
}

/**
 * Launch the Electron app with full test isolation:
 * - A private userData dir, so the sessions DB, agent-profiles.json and handoff
 *   briefs are all per-test and never touch real user data
 * - Spawns /bin/sh instead of the agent CLIs unless `realAgents` is set
 * - Each call gets a fresh database with zero sessions
 */
export async function launchApp(options: LaunchOptions = {}): Promise<{
  app: ElectronApplication
  page: Page
  testDbDir: string
}> {
  // One temp dir per test, used as Electron's userData root. Passing
  // --user-data-dir isolates everything the app persists, not just the DB:
  // agent profiles and handoff briefs live under userData too.
  const testDbDir = options.reuseDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'claude-sm-test-'))
  const testDbPath = path.join(testDbDir, 'sessions.db')

  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    NODE_ENV: 'test',
    CLAUDE_SM_TEST_DB_PATH: testDbPath, // Isolated database per test
    AGENTSPACE_LOG_DIR: path.join(testDbDir, 'logs'),
    ...(options.env ?? {})
  }
  if (options.realAgents) {
    // PtyManager keys the mock off this, so it must be absent, not just falsy.
    delete env.CLAUDE_SM_TEST
  } else {
    env.CLAUDE_SM_TEST = '1' // Use /bin/sh instead of the agent CLIs
  }

  const app = await electron.launch({
    args: ['.', `--user-data-dir=${path.join(testDbDir, 'userData')}`],
    cwd: process.cwd(),
    env
  })

  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')

  return { app, page, testDbDir }
}

/**
 * Close the app and clean up the test database directory.
 *
 * Pass `keepDir` when the test will relaunch against the same state — the caller
 * then owns cleanup.
 */
export async function closeApp(
  app: ElectronApplication,
  testDbDir: string,
  { keepDir = false } = {}
): Promise<void> {
  await app.close()
  // Each sandboxed CODEX_HOME gets a Codex daemon that outlives the app.
  spawnSync('pkill', ['-9', '-f', 'agentspace-codexhome-'])
  if (keepDir) return
  // Clean up temp database files
  try {
    fs.rmSync(testDbDir, { recursive: true, force: true })
  } catch {
    // Best-effort cleanup
  }
}
