import { ipcMain } from 'electron'
import type { CommanderTimer } from '../services/commander-timer'

export function registerCommanderIpc(
  timer: CommanderTimer,
  _broadcastToAll: (channel: string, ...args: unknown[]) => void
): void {
  ipcMain.handle('commander:toggle', async () => {
    timer.toggle()
    return timer.getState()
  })

  ipcMain.handle('commander:stop', async () => {
    timer.stop()
    return timer.getState()
  })

  ipcMain.handle('commander:getState', async () => {
    return timer.getState()
  })
}
