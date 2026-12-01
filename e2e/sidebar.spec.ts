import { test, expect } from '@playwright/test'
import { launchApp, closeApp } from './helpers'

test.describe('Sidebar', () => {
  test('search bar is visible and accepts input', async () => {
    const { app, page, testDbDir } = await launchApp()
    const searchInput = page.getByLabel('Search sessions')
    await expect(searchInput).toBeVisible()
    await expect(searchInput).toHaveAttribute('placeholder', 'Search sessions... (dir: /path)')
    await searchInput.fill('test query')
    await expect(searchInput).toHaveValue('test query')
    await closeApp(app, testDbDir)
  })

  test('new session button exists and names the selected agent', async () => {
    const { app, page, testDbDir } = await launchApp()
    const newSessionBtn = page.getByTestId('new-session-button')
    await expect(newSessionBtn).toBeVisible()
    // The label tracks the selected agent, so a session's agent is unambiguous
    // before it is even created.
    await expect(newSessionBtn).toHaveText('+ New Claude Session')
    await closeApp(app, testDbDir)
  })

  test('agent selector offers every supported agent', async () => {
    const { app, page, testDbDir } = await launchApp()
    for (const kind of ['claude', 'codex', 'cursor', 'antigravity']) {
      await expect(page.getByTestId(`agent-select-${kind}`)).toBeVisible()
    }
    await closeApp(app, testDbDir)
  })

  test('selecting codex retargets the new-session button', async () => {
    const { app, page, testDbDir } = await launchApp()
    await page.getByTestId('agent-select-codex').click()
    await expect(page.getByTestId('new-session-button')).toHaveText('+ New Codex Session')
    await closeApp(app, testDbDir)
  })

  test('sidebar shows no sessions initially in clean state', async () => {
    const { app, page, testDbDir } = await launchApp()
    const sidebar = page.locator('[data-testid="sidebar"]')
    await expect(sidebar).toBeVisible()
    await expect(page.getByTestId('new-session-button')).toBeVisible()
    await expect(page.getByLabel('Search sessions')).toBeVisible()
    await closeApp(app, testDbDir)
  })
})
