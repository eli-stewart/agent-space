import { test, expect } from '@playwright/test'
import { launchApp, closeApp } from './helpers'

test.describe('Workspace', () => {
  test('empty workspace shows guidance text', async () => {
    const { app, page, testDbDir } = await launchApp()
    await expect(
      page.getByText('Click a session in the sidebar or create a new one to get started')
    ).toBeVisible()
    await closeApp(app, testDbDir)
  })

  test('empty workspace guidance text is centered', async () => {
    const { app, page, testDbDir } = await launchApp()
    const guidance = page.getByText(
      'Click a session in the sidebar or create a new one to get started'
    )
    await expect(guidance).toBeVisible()
    await expect(guidance).toHaveCSS('display', 'flex')
    await expect(guidance).toHaveCSS('align-items', 'center')
    await expect(guidance).toHaveCSS('justify-content', 'center')
    await closeApp(app, testDbDir)
  })

  test('pressing Escape in empty workspace does not crash or change state', async () => {
    const { app, page, testDbDir } = await launchApp()
    await page.keyboard.press('Escape')
    await expect(
      page.getByText('Click a session in the sidebar or create a new one to get started')
    ).toBeVisible()
    await expect(page.locator('[data-testid="sidebar"]')).toBeVisible()
    await closeApp(app, testDbDir)
  })
})
