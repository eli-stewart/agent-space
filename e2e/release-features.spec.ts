import { test, expect } from '@playwright/test'
import { launchApp, closeApp } from './helpers'

test.describe('Release features', () => {
  test('window title is Agent Space 3', async () => {
    const { app, page, testDbDir } = await launchApp()
    expect(await page.title()).toBe('Agent Space 3')
    await closeApp(app, testDbDir)
  })

  // The history-drop fix: opening a session assigns a claude session id up front
  // (deterministic --session-id), instead of relying on flaky post-spawn
  // detection that could leave it null and make the session reopen blank.
  test('opening a session assigns a claudeSessionId immediately', async () => {
    const { app, page, testDbDir } = await launchApp()

    const id = await page.evaluate(async () => {
      const s = await window.electronAPI.createSession('/tmp/resume-test')
      await window.electronAPI.createTerminal({
        sessionId: s.id,
        cwd: '/tmp/resume-test',
        cols: 80,
        rows: 24
      })
      return s.id
    })

    await expect
      .poll(
        async () =>
          page.evaluate(
            async (sid) => (await window.electronAPI.getSession(sid))?.claudeSessionId ?? null,
            id
          ),
        { timeout: 5000 }
      )
      .not.toBeNull()

    await closeApp(app, testDbDir)
  })

  // Recovery wiring: linking a transcript persists the claude id so the session
  // becomes resumable again.
  test('linkTranscript relinks a session to a transcript id', async () => {
    const { app, page, testDbDir } = await launchApp()

    const result = await page.evaluate(async () => {
      const s = await window.electronAPI.createSession('/tmp/recover-test')
      const candidates = await window.electronAPI.recoverCandidates(s.id)
      await window.electronAPI.linkTranscript(s.id, 'recovered-session-id')
      const after = await window.electronAPI.getSession(s.id)
      return { candidatesIsArray: Array.isArray(candidates), linked: after?.claudeSessionId }
    })

    expect(result.candidatesIsArray).toBe(true)
    expect(result.linked).toBe('recovered-session-id')

    await closeApp(app, testDbDir)
  })

  // Remote launcher UI is present and opens its picker (does not depend on the
  // box being reachable — the dropdown renders immediately).
  test('remote session button opens the repo picker', async () => {
    const { app, page, testDbDir } = await launchApp()
    await page.getByLabel('New remote session').click()
    await expect(page.getByPlaceholder('Filter repos...')).toBeVisible({ timeout: 5000 })
    await closeApp(app, testDbDir)
  })
})
