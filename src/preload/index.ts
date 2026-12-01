import { contextBridge, ipcRenderer, clipboard } from 'electron'

// Each SessionItem registers its own listener for rename events,
// so we need more than the default 10 listener limit
ipcRenderer.setMaxListeners(500)
import type {
  ForkSessionPayload,
  TerminalCreatePayload,
  TerminalInputPayload,
  TerminalResizePayload,
  TerminalOutputPayload,
  SearchPayload
} from '../shared/types'
import type { AgentKind } from '../shared/agents'

const api = {
  createTerminal: (payload: TerminalCreatePayload) =>
    ipcRenderer.invoke('terminal:create', payload),
  killTerminal: (sessionId: string) => ipcRenderer.invoke('terminal:kill', sessionId),
  restartTerminal: (sessionId: string, dangerousMode: boolean) =>
    ipcRenderer.invoke('terminal:restart', sessionId, dangerousMode),
  replayTerminal: (sessionId: string): Promise<string> =>
    ipcRenderer.invoke('terminal:replay', sessionId),
  injectPrompt: (sessionId: string, prompt: string) =>
    ipcRenderer.invoke('terminal:inject', sessionId, prompt),
  sendInput: (payload: TerminalInputPayload) => ipcRenderer.send('terminal:input', payload),
  resizeTerminal: (payload: TerminalResizePayload) => ipcRenderer.send('terminal:resize', payload),
  onTerminalOutput: (callback: (payload: TerminalOutputPayload) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: TerminalOutputPayload): void =>
      callback(payload)
    ipcRenderer.on('terminal:output', handler)
    return (): void => {
      ipcRenderer.removeListener('terminal:output', handler)
    }
  },
  onTerminalExit: (callback: (sessionId: string, exitCode: number) => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      sessionId: string,
      exitCode: number
    ): void => callback(sessionId, exitCode)
    ipcRenderer.on('terminal:exit', handler)
    return (): void => {
      ipcRenderer.removeListener('terminal:exit', handler)
    }
  },
  createSession: (
    cwd: string,
    remoteHost?: string | null,
    options?: {
      agentKind?: AgentKind
      profileId?: string | null
      model?: string | null
      dangerousMode?: boolean
    }
  ) => ipcRenderer.invoke('session:create', cwd, remoteHost, options),
  listRemoteRepos: (
    host: string
  ): Promise<{
    reposDir: string
    repos: string[]
    error: string | null
  }> => ipcRenderer.invoke('remote:listRepos', host),
  listSessions: () => ipcRenderer.invoke('session:list'),
  getSession: (id: string) => ipcRenderer.invoke('session:get', id),
  updateSession: (id: string, fields: Record<string, unknown>) =>
    ipcRenderer.invoke('session:update', id, fields),
  deleteSession: (id: string) => ipcRenderer.invoke('session:delete', id),
  searchSessions: (payload: SearchPayload) => ipcRenderer.invoke('session:search', payload),
  getStatuses: () => ipcRenderer.invoke('session:statuses'),
  showSessionContextMenu: (sessionId: string) =>
    ipcRenderer.invoke('context-menu:session', sessionId),
  recoverCandidates: (
    sessionId: string
  ): Promise<
    {
      claudeSessionId: string
      mtimeMs: number
      sizeBytes: number
      preview: string
      linkedToOther: boolean
    }[]
  > => ipcRenderer.invoke('session:recoverCandidates', sessionId),
  linkTranscript: (sessionId: string, agentSessionId: string) =>
    ipcRenderer.invoke('session:linkTranscript', sessionId, agentSessionId),

  // Agents, accounts, and cross-agent handoff
  getAgentCatalog: () => ipcRenderer.invoke('agents:catalog'),
  getAgentProfiles: () => ipcRenderer.invoke('agents:profiles'),
  importExistingSessions: (): Promise<{ imported: number }> =>
    ipcRenderer.invoke('agents:importExisting'),
  addAgentProfile: (input: { kind: AgentKind; label: string; apiKeyEnv?: string }) =>
    ipcRenderer.invoke('agents:addProfile', input),
  removeAgentProfile: (id: string) => ipcRenderer.invoke('agents:removeProfile', id),
  renameAgentProfile: (id: string, label: string) =>
    ipcRenderer.invoke('agents:renameProfile', id, label),
  setDefaultAgentProfile: (kind: AgentKind, id: string) =>
    ipcRenderer.invoke('agents:setDefaultProfile', kind, id),
  setAgentProfileDir: (id: string, dir: string) =>
    ipcRenderer.invoke('agents:setProfileDir', id, dir),
  startAgentLogin: (profileId: string) => ipcRenderer.invoke('agents:startLogin', profileId),
  forkSession: (payload: ForkSessionPayload) => ipcRenderer.invoke('session:fork', payload),
  onProfilesChanged: (callback: () => void) => {
    const handler = (): void => callback()
    ipcRenderer.on('agents:profilesChanged', handler)
    return (): void => {
      ipcRenderer.removeListener('agents:profilesChanged', handler)
    }
  },
  /**
   * Fires when a handoff brief could NOT be auto-delivered — the target agent was
   * sitting on a prompt (trust dialog, sign-in) so typing into it would have been
   * unsafe. The brief is still on the session row; the UI offers to send it.
   */
  onHandoffPending: (callback: (sessionId: string) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, sessionId: string): void =>
      callback(sessionId)
    ipcRenderer.on('session:handoffPending', handler)
    return (): void => {
      ipcRenderer.removeListener('session:handoffPending', handler)
    }
  },
  onStartFork: (callback: (sessionId: string, agentKind: AgentKind, profileId: string) => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      sessionId: string,
      agentKind: AgentKind,
      profileId: string
    ): void => callback(sessionId, agentKind, profileId)
    ipcRenderer.on('session:start-fork', handler)
    return (): void => {
      ipcRenderer.removeListener('session:start-fork', handler)
    }
  },
  onStartRecover: (callback: (sessionId: string) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, sessionId: string): void =>
      callback(sessionId)
    ipcRenderer.on('session:start-recover', handler)
    return (): void => {
      ipcRenderer.removeListener('session:start-recover', handler)
    }
  },
  openDirectory: () => ipcRenderer.invoke('dialog:openDirectory'),
  newWindow: () => ipcRenderer.invoke('window:new'),
  // Native clipboard (reliable in Electron renderer, unlike navigator.clipboard under file://).
  readClipboard: (): string => clipboard.readText(),
  writeClipboard: (text: string): void => clipboard.writeText(text),
  onSessionUpdated: (callback: (sessionId: string) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, sessionId: string): void =>
      callback(sessionId)
    ipcRenderer.on('session:updated', handler)
    return (): void => {
      ipcRenderer.removeListener('session:updated', handler)
    }
  },
  onSessionRemoved: (callback: (sessionId: string) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, sessionId: string): void =>
      callback(sessionId)
    ipcRenderer.on('session:removed', handler)
    return (): void => {
      ipcRenderer.removeListener('session:removed', handler)
    }
  },
  onStartRename: (callback: (sessionId: string) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, sessionId: string): void =>
      callback(sessionId)
    ipcRenderer.on('session:start-rename', handler)
    return (): void => {
      ipcRenderer.removeListener('session:start-rename', handler)
    }
  },

  // Commander
  toggleCommander: () => ipcRenderer.invoke('commander:toggle'),
  stopCommander: () => ipcRenderer.invoke('commander:stop'),
  getCommanderState: () => ipcRenderer.invoke('commander:getState'),
  onCommanderTick: (cb: (mode: string, remaining: number) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, mode: string, remaining: number): void =>
      cb(mode, remaining)
    ipcRenderer.on('commander:tick', handler)
    return (): void => {
      ipcRenderer.removeListener('commander:tick', handler)
    }
  }
} as const

export type ElectronAPI = typeof api

contextBridge.exposeInMainWorld('electronAPI', api)
