import { ipcMain, Menu, BrowserWindow } from 'electron'
import type { MenuItemConstructorOptions } from 'electron'
import type { PtyManager } from '../services/pty-manager'
import type { SessionStore } from '../services/session-store'
import type { AgentProfileStore } from '../services/agent-profiles'
import { AGENT_KINDS, AGENT_LABELS } from '../../shared/agents'
import { getAdapter } from '../services/agents'
import { log } from '../services/logger'

export function registerContextMenuIpc(
  ptyManager: PtyManager,
  sessionStore: SessionStore,
  profiles: AgentProfileStore
): void {
  ipcMain.handle('context-menu:session', async (event, sessionId: string) => {
    log.info('Context menu opened', { sessionId })
    const win = BrowserWindow.fromWebContents(event.sender)
    const session = sessionStore.getById(sessionId)

    /**
     * "Continue in →" lists every agent × account. Picking one forks the session:
     * a new row is created for the target agent in the same cwd, primed with a
     * handoff brief. The source session is left untouched and still resumable.
     */
    const forkSubmenu: MenuItemConstructorOptions[] = []
    for (const kind of AGENT_KINDS) {
      const adapter = getAdapter(kind)
      const installed = ptyManager.isTestMode() || !!adapter.resolveBinary()
      const kindProfiles = profiles.listForKind(kind)
      for (const profile of kindProfiles) {
        const sameTarget = session?.agentKind === kind && session?.profileId === profile.id
        forkSubmenu.push({
          label:
            kindProfiles.length > 1
              ? `${AGENT_LABELS[kind]} · ${profile.label}`
              : AGENT_LABELS[kind],
          enabled: installed && !!session && !sameTarget,
          toolTip: installed ? undefined : `Not installed — ${adapter.installHint}`,
          click: () => {
            log.info('Context menu: fork', { sessionId, kind, profileId: profile.id })
            win?.webContents.send('session:start-fork', sessionId, kind, profile.id)
          }
        })
      }
    }

    const menu = Menu.buildFromTemplate([
      {
        label: 'Rename',
        click: () => {
          log.info('Context menu: rename', { sessionId })
          win?.webContents.send('session:start-rename', sessionId)
        }
      },
      {
        label: 'Continue in',
        submenu: forkSubmenu
      },
      {
        label: 'Recover History…',
        click: () => {
          log.info('Context menu: recover history', { sessionId })
          win?.webContents.send('session:start-recover', sessionId)
        }
      },
      { type: 'separator' },
      {
        label: 'Kill Process',
        click: () => {
          log.info('Context menu: kill process', { sessionId })
          ptyManager.kill(sessionId)
          sessionStore.unlock(sessionId)
          sessionStore.update(sessionId, { status: 'idle', pid: null })
          win?.webContents.send('session:updated', sessionId)
        }
      },
      {
        label: 'Remove Session',
        click: () => {
          log.info('Context menu: remove session', { sessionId })
          ptyManager.kill(sessionId)
          sessionStore.unlock(sessionId)
          sessionStore.delete(sessionId)
          win?.webContents.send('session:removed', sessionId)
        }
      }
    ])
    menu.popup({ window: win! })
  })
}
