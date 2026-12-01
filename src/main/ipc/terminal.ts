import { ipcMain } from 'electron'
import type { BrowserWindow } from 'electron'
import type { PtyManager } from '../services/pty-manager'
import type { SessionStore } from '../services/session-store'
import type { SessionLauncher } from '../services/session-launcher'
import type {
  TerminalCreatePayload,
  TerminalInputPayload,
  TerminalResizePayload
} from '../../shared/types'
import { log } from '../services/logger'

export function registerTerminalIpc(
  ptyManager: PtyManager,
  sessionStore: SessionStore,
  launcher: SessionLauncher,
  _getWindow: () => BrowserWindow | null
): void {
  ipcMain.on('terminal:input', (_event, payload: TerminalInputPayload) => {
    ptyManager.write(payload.sessionId, payload.data)
  })

  ipcMain.on('terminal:resize', (_event, payload: TerminalResizePayload) => {
    ptyManager.resize(payload.sessionId, payload.cols, payload.rows)
  })

  ipcMain.handle('terminal:create', async (_event, payload: TerminalCreatePayload) => {
    log.info('terminal:create', {
      sessionId: payload.sessionId,
      cwd: payload.cwd,
      resumeSessionId: payload.resumeSessionId,
      dangerousMode: payload.dangerousMode,
      agentKind: payload.agentKind,
      profileId: payload.profileId
    })
    // All the agent/account/id/injection logic lives in SessionLauncher so the
    // fork flow and a plain open share exactly one path.
    return launcher.launch(payload)
  })

  ipcMain.handle('terminal:restart', async (_event, sessionId: string, dangerousMode: boolean) => {
    log.info('terminal:restart', { sessionId, dangerousMode })
    return launcher.restart(sessionId, dangerousMode)
  })

  ipcMain.handle('terminal:replay', async (_event, sessionId: string) => {
    return ptyManager.getReplayBuffer(sessionId)
  })

  /**
   * Type a prompt into a session and submit it, the way the handoff flow does.
   * Same mechanism the herd control socket already exposes to external callers —
   * this is the in-app entry point.
   */
  ipcMain.handle('terminal:inject', async (_event, sessionId: string, prompt: string) => {
    if (typeof prompt !== 'string' || !prompt) return { error: 'prompt required' }
    const delivered = ptyManager.submitText(sessionId, prompt)
    log.info('terminal:inject', { sessionId, delivered, bytes: prompt.length })
    return delivered ? { ok: true } : { error: 'session not live' }
  })

  ipcMain.handle('terminal:kill', async (_event, sessionId: string) => {
    log.info('terminal:kill', { sessionId })
    ptyManager.kill(sessionId)
    sessionStore.unlock(sessionId)
    sessionStore.update(sessionId, { status: 'idle', pid: null })
  })
}
