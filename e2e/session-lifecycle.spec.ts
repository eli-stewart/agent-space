import { test, expect } from '@playwright/test'
import { launchApp, closeApp } from './helpers'

test.describe('Session Lifecycle', () => {
  test('can create a session via IPC and see it in sidebar', async () => {
    const { app, page, testDbDir } = await launchApp()

    await page.evaluate(async () => {
      await window.electronAPI.createSession('/tmp')
    })

    await page.reload()
    await page.waitForLoadState('domcontentloaded')

    await expect(page.getByText('Unnamed Session').first()).toBeVisible({ timeout: 5000 })
    await closeApp(app, testDbDir)
  })

  test('creating multiple sessions shows them all in sidebar', async () => {
    const { app, page, testDbDir } = await launchApp()

    await page.evaluate(async () => {
      await window.electronAPI.createSession('/tmp/project-a')
      await window.electronAPI.createSession('/tmp/project-b')
      await window.electronAPI.createSession('/tmp/project-c')
    })

    await page.reload()
    await page.waitForLoadState('domcontentloaded')

    await expect(page.getByText('project-a')).toBeVisible({ timeout: 5000 })
    await expect(page.getByText('project-b')).toBeVisible({ timeout: 5000 })
    await expect(page.getByText('project-c')).toBeVisible({ timeout: 5000 })
    await closeApp(app, testDbDir)
  })

  test('search filters sessions by cwd', async () => {
    const { app, page, testDbDir } = await launchApp()

    await page.evaluate(async () => {
      await window.electronAPI.createSession('/tmp/alpha-project')
      await window.electronAPI.createSession('/tmp/beta-project')
    })

    await page.reload()
    await page.waitForLoadState('domcontentloaded')

    await expect(page.getByText('alpha-project')).toBeVisible({ timeout: 5000 })
    await expect(page.getByText('beta-project')).toBeVisible({ timeout: 5000 })

    const searchInput = page.getByLabel('Search sessions')
    await searchInput.fill('alpha')
    await page.waitForTimeout(500)

    await expect(page.getByText('alpha-project')).toBeVisible()
    await expect(page.getByText('beta-project')).not.toBeVisible()
    await closeApp(app, testDbDir)
  })

  test('clearing search shows all sessions again', async () => {
    const { app, page, testDbDir } = await launchApp()

    await page.evaluate(async () => {
      await window.electronAPI.createSession('/tmp/first')
      await window.electronAPI.createSession('/tmp/second')
    })

    await page.reload()
    await page.waitForLoadState('domcontentloaded')

    await expect(page.getByText('first').first()).toBeVisible({ timeout: 5000 })
    await expect(page.getByText('second').first()).toBeVisible({ timeout: 5000 })

    const searchInput = page.getByLabel('Search sessions')
    await searchInput.fill('first')
    await page.waitForTimeout(500)
    await expect(page.getByText('second').first()).not.toBeVisible()

    await searchInput.fill('')
    await page.waitForTimeout(500)

    await expect(page.getByText('first').first()).toBeVisible()
    await expect(page.getByText('second').first()).toBeVisible()
    await closeApp(app, testDbDir)
  })

  test('can delete a session via IPC', async () => {
    const { app, page, testDbDir } = await launchApp()

    const sessionId = await page.evaluate(async () => {
      const session = await window.electronAPI.createSession('/tmp/to-delete')
      return session.id
    })

    await page.reload()
    await page.waitForLoadState('domcontentloaded')
    await expect(page.getByText('to-delete')).toBeVisible({ timeout: 5000 })

    await page.evaluate(async (id: string) => {
      await window.electronAPI.deleteSession(id)
    }, sessionId)

    await page.reload()
    await page.waitForLoadState('domcontentloaded')
    await expect(page.getByText('to-delete')).not.toBeVisible({ timeout: 5000 })
    await closeApp(app, testDbDir)
  })
})
