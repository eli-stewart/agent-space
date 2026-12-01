// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'

// Mock heavy child components
vi.mock('./components/sidebar/Sidebar', () => ({
  Sidebar: () => <div data-testid="sidebar">Sidebar</div>
}))
vi.mock('./components/workspace/WorkspaceGrid', () => ({
  WorkspaceGrid: () => <div data-testid="workspace">Workspace</div>
}))
vi.mock('./components/KeyboardShortcuts', () => ({
  KeyboardShortcuts: () => null
}))
vi.mock('./components/StatusPoller', () => ({
  StatusPoller: () => null
}))
vi.mock('./components/commander/CommanderBar', () => ({
  CommanderBar: () => null
}))
vi.mock('./components/commander/CommanderTicker', () => ({
  CommanderTicker: () => null
}))

// Mock window.electronAPI
Object.defineProperty(window, 'electronAPI', {
  value: {
    listSessions: vi.fn().mockResolvedValue([]),
    onTerminalExit: vi.fn().mockReturnValue(() => {}),
    getAgentCatalog: vi.fn().mockResolvedValue([]),
    getAgentProfiles: vi.fn().mockResolvedValue([]),
    importExistingSessions: vi.fn().mockResolvedValue({ imported: 0 }),
    onProfilesChanged: vi.fn().mockReturnValue(() => {}),
    onHandoffPending: vi.fn().mockReturnValue(() => {}),
    injectPrompt: vi.fn(),
    onStartFork: vi.fn().mockReturnValue(() => {}),
    forkSession: vi.fn(),
    startAgentLogin: vi.fn(),
    addAgentProfile: vi.fn(),
    removeAgentProfile: vi.fn(),
    renameAgentProfile: vi.fn(),
    setDefaultAgentProfile: vi.fn(),
    onSessionUpdated: vi.fn().mockReturnValue(() => {}),
    onSessionRemoved: vi.fn().mockReturnValue(() => {}),
    getStatuses: vi.fn().mockResolvedValue({}),
    createTerminal: vi.fn(),
    killTerminal: vi.fn(),
    sendInput: vi.fn(),
    resizeTerminal: vi.fn(),
    onTerminalOutput: vi.fn().mockReturnValue(() => {}),
    createSession: vi.fn(),
    updateSession: vi.fn(),
    deleteSession: vi.fn(),
    searchSessions: vi.fn(),
    showSessionContextMenu: vi.fn(),
    openDirectory: vi.fn(),
    getSession: vi.fn().mockResolvedValue(null),
    listRemoteRepos: vi.fn().mockResolvedValue({ reposDir: 'repos', repos: [], error: null }),
    recoverCandidates: vi.fn().mockResolvedValue([]),
    linkTranscript: vi.fn(),
    onStartRecover: vi.fn().mockReturnValue(() => {}),
    onStartRename: vi.fn().mockReturnValue(() => {}),
    toggleCommander: vi.fn().mockResolvedValue({ mode: 'off', remaining: 0 }),
    stopCommander: vi.fn().mockResolvedValue({ mode: 'off', remaining: 0 }),
    getCommanderState: vi.fn().mockResolvedValue({ mode: 'off', remaining: 0 }),
    onCommanderTick: vi.fn().mockReturnValue(() => {})
  },
  writable: true
})

import { App } from './App'

describe('App', () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('renders without crashing', () => {
    const { container } = render(<App />)
    expect(container).toBeTruthy()
  })

  it('renders sidebar and workspace', () => {
    const { getByTestId } = render(<App />)
    expect(getByTestId('sidebar')).toBeTruthy()
    expect(getByTestId('workspace')).toBeTruthy()
  })
})
