import { ipcMain, dialog } from 'electron'
import { log } from '../services/logger'

export function registerDialogIpc(): void {
  ipcMain.handle('dialog:openDirectory', async () => {
    const result = await dialog.showOpenDialog({
      properties: ['openDirectory']
    })
    if (result.canceled) {
      log.info('Dialog: directory open canceled')
      return null
    }
    log.info('Dialog: directory selected', { path: result.filePaths[0] })
    return result.filePaths[0]
  })
}
