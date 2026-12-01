import { test, expect } from '@playwright/test'
import { launchApp, closeApp } from './helpers'

test.describe('Grid Reflow', () => {
  test('clicking a session in sidebar removes empty workspace message', async () => {
    const { app, page, testDbDir } = await launchApp()

    await expect(
      page.getByText('Click a session in the sidebar or create a new one to get started')
    ).toBeVisible()

    await page.evaluate(async () => {
      await window.electronAPI.createSession('/tmp/grid-test')
    })

    await page.reload()
    await page.waitForLoadState('domcontentloaded')
    await expect(page.getByText('grid-test')).toBeVisible({ timeout: 5000 })

    // Click the session to add it to grid — in test mode this spawns /bin/sh, not claude
    await page.getByText('Unnamed Session').first().click()

    await expect(
      page.getByText('Click a session in the sidebar or create a new one to get started')
    ).not.toBeVisible({ timeout: 5000 })

    await closeApp(app, testDbDir)
  })

  test('window has expected default dimensions', async () => {
    const { app, testDbDir } = await launchApp()

    const size = await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]
      return win?.getSize()
    })

    expect(size).toBeTruthy()
    expect(size![0]).toBe(1400)
    expect(size![1]).toBe(900)

    await closeApp(app, testDbDir)
  })
})
