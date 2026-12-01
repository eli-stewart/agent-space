import { app, BrowserWindow, ipcMain } from 'electron'
import { join } from 'node:path'
import { is } from '@electron-toolkit/utils'
import { createDatabase } from './db/connection'
import { SessionStore } from './services/session-store'
import { PtyManager } from './services/pty-manager'
import { AutoNamer } from './services/auto-namer'
import { INSTANCE_ID } from './instance-id'
import { registerTerminalIpc } from './ipc/terminal'
import { registerSessionIpc } from './ipc/session'
import { registerDialogIpc } from './ipc/dialog'
import { registerContextMenuIpc } from './ipc/context-menu'
import { registerCommanderIpc } from './ipc/commander'
import { registerRemoteIpc } from './ipc/remote'
import { registerAgentsIpc } from './ipc/agents'
import { AgentProfileStore } from './services/agent-profiles'
import { SessionLauncher } from './services/session-launcher'
import { AgentUpdater } from './services/agent-updater'
import { indexExistingSessions } from './services/session-indexer'
import { CommanderTimer } from './services/commander-timer'
import { startHerdControlServer, type HerdControlHandle } from './services/herd-control-server'
import { migrateLegacyUserData } from './services/user-data-migration'
import { log } from './services/logger'

const windows = new Set<BrowserWindow>()
let herdControl: HerdControlHandle | null = null
const agentUpdater = new AgentUpdater()

function broadcastToAll(channel: string, ...args: unknown[]): void {
  for (const win of windows) {
    win.webContents.send(channel, ...args)
  }
}

app.whenReady().then(() => {
  log.info('App starting', { instanceId: INSTANCE_ID })
  // Carry the database over from the pre-rename (Cllama Herd) userData dir.
  migrateLegacyUserData()
  const db = createDatabase()
  const sessionStore = new SessionStore(db, INSTANCE_ID)

  sessionStore.clearStaleLocks()
  sessionStore.resetOwnedSessions()

  const autoNamer = new AutoNamer(sessionStore, (sessionId, _name) => {
    broadcastToAll('session:updated', sessionId)
  })

  const ptyManager = new PtyManager(
    (sessionId, data) => {
      broadcastToAll('terminal:output', { sessionId, data })
      autoNamer.onOutput(sessionId, data)
    },
    (sessionId, exitCode) => {
      log.info('PTY exit', { sessionId, exitCode })
      sessionStore.unlock(sessionId)
      sessionStore.update(sessionId, { status: 'idle', pid: null })
      broadcastToAll('terminal:exit', sessionId, exitCode)
    }
  )

  const commanderTimer = new CommanderTimer((mode, remaining) => {
    broadcastToAll('commander:tick', mode, remaining)
  })
  registerCommanderIpc(commanderTimer, broadcastToAll)

  // Accounts (per-agent logins) and the launcher that resolves agent + profile
  // for every spawn, shared by plain opens and cross-agent forks.
  const profileStore = new AgentProfileStore(join(app.getPath('userData'), 'agent-profiles.json'))
  const launcher = new SessionLauncher(
    ptyManager,
    sessionStore,
    profileStore,
    broadcastToAll,
    join(app.getPath('userData'), 'handoffs')
  )

  registerTerminalIpc(ptyManager, sessionStore, launcher, () => BrowserWindow.getFocusedWindow())
  registerSessionIpc(sessionStore, ptyManager, profileStore, launcher)
  registerDialogIpc()
  registerContextMenuIpc(ptyManager, sessionStore, profileStore)
  registerRemoteIpc()
  registerAgentsIpc(profileStore, sessionStore, ptyManager, broadcastToAll)

  // Local control endpoint: lets external local processes (the Slack loop and
  // other herd agents) inject prompts into any managed session. Non-fatal if
  // it can't start — another instance may already own the socket.
  const socketPath =
    process.env.HERD_CONTROL_SOCKET_PATH || join(app.getPath('userData'), 'herd-control.sock')
  startHerdControlServer({ ptyManager, sessionStore, log, socketPath })
    .then((handle) => {
      herdControl = handle
    })
    .catch((error) => {
      log.warn('Herd control server not started', { error: String(error) })
    })

  // IPC to open a new window
  ipcMain.handle('window:new', () => {
    log.info('IPC window:new requested')
    createWindow()
  })

  // Importing pre-existing conversations is opt-in, not automatic.
  //
  // Auto-importing turned a fresh install into a wall of history: on one machine
  // it pulled in 417 old conversations at first launch, on top of whatever came
  // across from a previous version. The sidebar is for work you are doing, so the
  // import is now a deliberate action (Accounts → Import existing conversations),
  // and the agents' own transcript stores remain the source of truth if you want
  // it later.
  if (process.env.AGENTSPACE_STARTUP_INDEX === '1') {
    indexExistingSessions(sessionStore, profileStore).then((count) => {
      log.info('Session indexing complete', { count })
      if (count > 0) {
        broadcastToAll('session:updated', '')
      }
    })
  }

  // Tests must not change the CLIs installed on the machine.
  if (process.env.NODE_ENV !== 'test' && process.env.AGENTSPACE_AGENT_AUTO_UPDATE !== '0') {
    agentUpdater.start()
  }

  createWindow()

  // macOS: don't quit when all windows are closed
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })

  // macOS: re-create window when dock icon clicked and no windows exist
  app.on('activate', () => {
    if (windows.size === 0) createWindow()
  })

  app.on('before-quit', () => {
    log.info('App quitting')
    herdControl?.close()
    agentUpdater.stop()
    commanderTimer.destroy()
    ptyManager.killAll()
    sessionStore.unlockAll()
    db.close()
  })
})

function createWindow(): BrowserWindow {
  log.info('Window create')
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: false,
      nodeIntegration: false
    },
    titleBarStyle: 'hiddenInset'
  })

  windows.add(win)
  win.on('closed', () => {
    log.info('Window closed', { remainingWindows: windows.size - 1 })
    windows.delete(win)
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'))
  }

  return win
}
