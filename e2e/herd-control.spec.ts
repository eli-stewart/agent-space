import { test, expect, _electron as electron } from '@playwright/test'
import type { ElectronApplication } from 'playwright'
import http from 'node:http'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'

/**
 * End-to-end: drive the control socket from outside the app and assert the
 * injected text actually reaches a live PTY and executes. The PTY runs /bin/sh
 * (CLAUDE_SM_TEST=1), which echoes commands, so a unique marker proves the
 * text + submitting \r landed. Bracketed-paste / Ink-specific behaviour is not
 * exercised here (sh ignores it); that is covered by the unit tests and a
 * manual check against a real Claude session.
 */

function post(socketPath: string, urlPath: string, body: unknown): Promise<number> {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body)
    const req = http.request(
      {
        socketPath,
        path: urlPath,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(payload)
        }
      },
      (res) => {
        res.resume()
        res.on('end', () => resolve(res.statusCode || 0))
      }
    )
    req.on('error', reject)
    req.write(payload)
    req.end()
  })
}

test('inject via control socket reaches a live PTY and executes', async () => {
  const testDbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-sm-herd-'))
  const socketPath = path.join(testDbDir, 'herd-control.sock')

  const app: ElectronApplication = await electron.launch({
    args: ['.', `--user-data-dir=${path.join(testDbDir, 'userData')}`],
    cwd: process.cwd(),
    env: {
      ...process.env,
      NODE_ENV: 'test',
      AGENTSPACE_LOG_DIR: path.join(testDbDir, 'logs'),
      CLAUDE_SM_TEST: '1',
      CLAUDE_SM_TEST_DB_PATH: path.join(testDbDir, 'sessions.db'),
      HERD_CONTROL_SOCKET_PATH: socketPath
    }
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')

  // Create a session and spawn its PTY (runs /bin/sh in test mode).
  const sessionId: string = await page.evaluate(async () => {
    const s = await window.electronAPI.createSession('/tmp')
    await window.electronAPI.createTerminal({ sessionId: s.id, cwd: '/tmp', cols: 80, rows: 24 })
    return s.id
  })

  // Wait for the socket to exist (server starts async on app ready).
  await expect.poll(() => fs.existsSync(socketPath), { timeout: 5000 }).toBe(true)

  const marker = `herd_marker_${Date.now()}`
  const status = await post(socketPath, `/sessions/${sessionId}/input`, {
    prompt: `echo ${marker}`
  })
  expect(status).toBe(200)

  // The shell should echo the marker into its output; replay buffer captures it.
  await expect
    .poll(async () => page.evaluate((id) => window.electronAPI.replayTerminal(id), sessionId), {
      timeout: 5000
    })
    .toContain(marker)

  await app.close()
  fs.rmSync(testDbDir, { recursive: true, force: true })
})
