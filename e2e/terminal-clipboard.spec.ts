import { test, expect } from '@playwright/test'
import type { Page } from 'playwright'
import { launchApp, closeApp } from './helpers'

// CLAUDE_SM_TEST mode runs /bin/sh in the PTY. We verify paste by having the
// shell execute a pasted command (filesystem side-effect — renderer-agnostic,
// since the WebGL renderer keeps text on a canvas, not in the DOM), and verify
// copy by driving a real xterm selection through the test handle and reading
// Electron's clipboard.
const COPY = process.platform === 'darwin' ? 'Meta+c' : 'Control+c'

async function openTerminal(page: Page, cwd: string): Promise<string> {
  const id = await page.evaluate(async (c) => {
    const s = await window.electronAPI.createSession(c)
    return s.id
  }, cwd)
  await page.reload()
  await page.waitForLoadState('domcontentloaded')
  await page
    .getByText(cwd.split('/').pop() as string)
    .first()
    .click()
  await page
    .locator(`[data-testid="xterm-container-${id}"]`)
    .waitFor({ state: 'visible', timeout: 8000 })
  await page.waitForTimeout(700) // let /bin/sh come up
  return id
}

// Write text into the terminal buffer and select it, deterministically.
async function writeAndSelect(page: Page, id: string, text: string): Promise<void> {
  await page.evaluate(
    ({ sid, t }) =>
      new Promise<void>((resolve) => {
        const el = document.querySelector(`[data-testid="xterm-container-${sid}"]`) as unknown as {
          __xterm: { write: (s: string) => void; selectAll: () => void; focus: () => void }
        }
        el.__xterm.focus()
        el.__xterm.write(t)
        setTimeout(() => {
          el.__xterm.selectAll()
          resolve()
        }, 120)
      }),
    { sid: id, t: text }
  )
}

test.describe('Terminal clipboard', () => {
  // Cmd/Ctrl+V is handled by xterm's native paste (we intentionally do NOT add
  // our own, to avoid double-paste). Right-click paste is our explicit path, so
  // that's what we drive here, asserting the clipboard text reaches the PTY:
  // contextmenu → readClipboard → term.paste → onData → sendInput.
  test('right-click pastes the clipboard into the terminal input', async () => {
    const { app, page, testDbDir } = await launchApp()
    const id = await openTerminal(page, '/tmp/clip-paste')

    // Observe the PTY-bound data via a real xterm onData listener (added through
    // the test handle). We can't spy on window.electronAPI.sendInput — the
    // contextBridge object is frozen — but term.paste() fires onData, which is
    // exactly what the component forwards to the PTY.
    await page.evaluate((sid) => {
      const el = document.querySelector(`[data-testid="xterm-container-${sid}"]`) as unknown as {
        __xterm: { onData: (cb: (d: string) => void) => void }
      }
      const w = window as unknown as { __data: string[] }
      w.__data = []
      el.__xterm.onData((d) => w.__data.push(d))
    }, id)

    await app.evaluate(({ clipboard }) => clipboard.writeText('echo RIGHTCLICK_8842'))
    await page.locator(`[data-testid="xterm-container-${id}"]`).click({ button: 'right' })

    await expect
      .poll(
        async () =>
          page.evaluate(() => (window as unknown as { __data: string[] }).__data.join('')),
        {
          timeout: 6000
        }
      )
      .toContain('echo RIGHTCLICK_8842')

    await closeApp(app, testDbDir)
  })

  test('selecting text auto-copies it to the clipboard', async () => {
    const { app, page, testDbDir } = await launchApp()
    const id = await openTerminal(page, '/tmp/clip-copy')

    await app.evaluate(({ clipboard }) => clipboard.writeText('__cleared__'))
    await writeAndSelect(page, id, 'COPYMARK_5571xyz')

    await expect
      .poll(async () => app.evaluate(({ clipboard }) => clipboard.readText()), { timeout: 6000 })
      .toContain('COPYMARK_5571xyz')

    await closeApp(app, testDbDir)
  })

  test('OSC 52 from a remote program writes to the system clipboard', async () => {
    const { app, page, testDbDir } = await launchApp()
    const id = await openTerminal(page, '/tmp/clip-osc')

    await app.evaluate(({ clipboard }) => clipboard.writeText('__cleared__'))
    // Simulate exactly what tmux/vim/claude send over SSH when you copy:
    // OSC 52 with base64 payload. This is terminal *output*, so write it into
    // the xterm buffer via the handle.
    await page.evaluate((sid) => {
      const el = document.querySelector(`[data-testid="xterm-container-${sid}"]`) as unknown as {
        __xterm: { write: (s: string) => void }
      }
      const b64 = btoa('REMOTE_OSC_COPY_42')
      el.__xterm.write(`]52;c;${b64}`)
    }, id)

    await expect
      .poll(async () => app.evaluate(({ clipboard }) => clipboard.readText()), { timeout: 6000 })
      .toBe('REMOTE_OSC_COPY_42')

    await closeApp(app, testDbDir)
  })

  test('Cmd/Ctrl+C copies the current selection', async () => {
    const { app, page, testDbDir } = await launchApp()
    const id = await openTerminal(page, '/tmp/clip-copyc')

    await writeAndSelect(page, id, 'CMDC_3390abc')
    // Clear the clipboard that auto-copy just set, so we prove the key path.
    await app.evaluate(({ clipboard }) => clipboard.writeText('__cleared__'))
    await page.keyboard.press(COPY)

    await expect
      .poll(async () => app.evaluate(({ clipboard }) => clipboard.readText()), { timeout: 6000 })
      .toContain('CMDC_3390abc')

    await closeApp(app, testDbDir)
  })
})
