import { test, expect } from '@playwright/test'
import { launchApp, closeApp } from './helpers'

test.describe('App Launch', () => {
  test('app opens a window', async () => {
    const { app, page, testDbDir } = await launchApp()
    const title = await page.title()
    expect(title).toBeTruthy()
    const isVisible = await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]
      return win?.isVisible()
    })
    expect(isVisible).toBe(true)
    await closeApp(app, testDbDir)
  })

  test('shows empty workspace message', async () => {
    const { app, page, testDbDir } = await launchApp()
    await expect(
      page.getByText('Click a session in the sidebar or create a new one to get started')
    ).toBeVisible()
    await closeApp(app, testDbDir)
  })

  test('sidebar is visible with New Session button', async () => {
    const { app, page, testDbDir } = await launchApp()
    await expect(page.getByTestId('new-session-button')).toBeVisible()
    await closeApp(app, testDbDir)
  })

  test('sidebar has correct width', async () => {
    const { app, page, testDbDir } = await launchApp()
    const sidebar = page.locator('[data-testid="sidebar"]')
    await expect(sidebar).toBeVisible()
    const box = await sidebar.boundingBox()
    expect(box).toBeTruthy()
    expect(box!.width).toBe(260)
    await closeApp(app, testDbDir)
  })
})
