// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, cleanup, fireEvent } from '@testing-library/react'
import type { AppState } from '../../stores/app-state'
import { makeSession } from '../../../../shared/session-fixture'

// Mock child components
vi.mock('./SessionItem', () => ({
  SessionItem: ({ session, inGrid, onClick }: any) => (
    <div data-testid={`session-item-${session.id}`} data-in-grid={inGrid} onClick={onClick}>
      {session.name || 'Unnamed Session'}
    </div>
  )
}))

vi.mock('./SearchBar', () => ({
  SearchBar: () => <div data-testid="search-bar" />,
  parseSearch: (query: string) => {
    const dirMatch = query.match(/^(?:dir:|in:)(.+)$/i)
    if (dirMatch) return { text: '', dirFilter: dirMatch[1].trim() }
    return { text: query, dirFilter: null }
  }
}))

vi.mock('./NewSessionButton', () => ({
  NewSessionButton: () => <div data-testid="new-session-button" />
}))

// Mock window.electronAPI
Object.defineProperty(window, 'electronAPI', {
  value: {
    sendInput: vi.fn(),
    resizeTerminal: vi.fn(),
    onTerminalOutput: vi.fn().mockReturnValue(() => {}),
    onTerminalExit: vi.fn().mockReturnValue(() => {}),
    getAgentCatalog: vi.fn().mockResolvedValue([]),
    getAgentProfiles: vi.fn().mockResolvedValue([]),
    importExistingSessions: vi.fn().mockResolvedValue({ imported: 0 }),
    onProfilesChanged: vi.fn().mockReturnValue(() => {}),
    onStartFork: vi.fn().mockReturnValue(() => {}),
    forkSession: vi.fn(),
    startAgentLogin: vi.fn(),
    addAgentProfile: vi.fn(),
    removeAgentProfile: vi.fn(),
    renameAgentProfile: vi.fn(),
    setDefaultAgentProfile: vi.fn(),
    createTerminal: vi.fn(),
    killTerminal: vi.fn(),
    createSession: vi.fn(),
    listSessions: vi.fn(),
    updateSession: vi.fn(),
    deleteSession: vi.fn(),
    searchSessions: vi.fn(),
    getStatuses: vi.fn(),
    showSessionContextMenu: vi.fn(),
    openDirectory: vi.fn(),
    onSessionUpdated: vi.fn().mockReturnValue(() => {}),
    onSessionRemoved: vi.fn().mockReturnValue(() => {}),
    onStartRename: vi.fn().mockReturnValue(() => {})
  },
  writable: true
})

// We mock the app-state module to provide controlled state
const mockDispatch = vi.fn()
let mockState: AppState = {
  sessions: [],
  gridQueue: [],
  exitedSessions: new Set(),
  terminalGeneration: new Map(),
  zoomedSessionId: null,
  activeSessionId: null,
  sidebarCollapsed: false,
  searchQuery: '',
  commanderMode: 'off',
  commanderRemaining: 0,
  deepProblem: '',
  pendingNotifications: [],
  focusSessionId: null
}

vi.mock('../../stores/app-state', () => ({
  useAppState: () => mockState,
  useAppDispatch: () => mockDispatch
}))

import { Sidebar } from './Sidebar'

describe('Sidebar', () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
    mockState = {
      sessions: [],
      gridQueue: [],
      exitedSessions: new Set(),
      terminalGeneration: new Map(),
      zoomedSessionId: null,
      activeSessionId: null,
      sidebarCollapsed: false,
      searchQuery: '',
      commanderMode: 'off',
      commanderRemaining: 0,
      deepProblem: '',
      pendingNotifications: [],
      focusSessionId: null
    }
  })

  it('renders session list', () => {
    mockState = {
      ...mockState,
      sessions: [
        makeSession({ id: 's1', name: 'Session 1' }),
        makeSession({ id: 's2', name: 'Session 2' })
      ]
    }

    const { getByTestId } = render(<Sidebar />)
    expect(getByTestId('session-item-s1')).toBeTruthy()
    expect(getByTestId('session-item-s2')).toBeTruthy()
  })

  it('sorts sessions by updatedAt DESC', () => {
    mockState = {
      ...mockState,
      sessions: [
        makeSession({ id: 'old', name: 'Old', updatedAt: '2025-01-01T00:00:00Z' }),
        makeSession({ id: 'new', name: 'New', updatedAt: '2025-06-01T00:00:00Z' })
      ]
    }

    const { container } = render(<Sidebar />)
    const items = container.querySelectorAll('[data-testid^="session-item-"]')
    expect(items[0].getAttribute('data-testid')).toBe('session-item-new')
    expect(items[1].getAttribute('data-testid')).toBe('session-item-old')
  })

  it('shows "in grid" state for sessions in gridQueue', () => {
    mockState = {
      ...mockState,
      sessions: [
        makeSession({ id: 's1', name: 'In Grid' }),
        makeSession({ id: 's2', name: 'Not In Grid' })
      ],
      gridQueue: ['s1']
    }

    const { getByTestId } = render(<Sidebar />)
    expect(getByTestId('session-item-s1').getAttribute('data-in-grid')).toBe('true')
    expect(getByTestId('session-item-s2').getAttribute('data-in-grid')).toBe('false')
  })

  it('collapsed mode renders narrow strip with dots', () => {
    mockState = {
      ...mockState,
      sessions: [
        makeSession({ id: 's1', status: 'running' }),
        makeSession({ id: 's2', status: 'idle' })
      ],
      sidebarCollapsed: true
    }

    const { getByTestId, queryByTestId } = render(<Sidebar />)
    expect(getByTestId('sidebar-collapsed')).toBeTruthy()
    expect(getByTestId('dot-s1')).toBeTruthy()
    expect(getByTestId('dot-s2')).toBeTruthy()
    // Should not render full sidebar elements
    expect(queryByTestId('sidebar')).toBeNull()
  })

  it('clicking idle session dispatches ADD_TO_GRID and calls createTerminal', () => {
    mockState = {
      ...mockState,
      sessions: [
        makeSession({ id: 's1', status: 'idle', cwd: '/home/user/project', lockedBy: null })
      ]
    }

    const { getByTestId } = render(<Sidebar />)
    fireEvent.click(getByTestId('session-item-s1'))

    expect(mockDispatch).toHaveBeenCalledWith({ type: 'ADD_TO_GRID', sessionId: 's1' })
    expect(window.electronAPI.createTerminal).toHaveBeenCalledWith({
      sessionId: 's1',
      cwd: '/home/user/project',
      cols: 80,
      rows: 24,
      resumeSessionId: undefined,
      remoteHost: undefined,
      // Reopening must reuse the session's own agent, account and model —
      // otherwise a Codex session would silently relaunch as Claude.
      agentKind: 'claude',
      profileId: null,
      model: null
    })
  })

  it('reopens a session under its own agent and account, not the default', () => {
    mockState = {
      ...mockState,
      sessions: [
        makeSession({
          id: 's1',
          status: 'idle',
          cwd: '/home/user/project',
          lockedBy: null,
          agentKind: 'codex',
          profileId: 'codex-work',
          model: 'gpt-5.1-codex',
          agentSessionId: 'codex-uuid-1'
        })
      ]
    }

    const { getByTestId } = render(<Sidebar />)
    fireEvent.click(getByTestId('session-item-s1'))

    expect(window.electronAPI.createTerminal).toHaveBeenCalledWith(
      expect.objectContaining({
        agentKind: 'codex',
        profileId: 'codex-work',
        model: 'gpt-5.1-codex',
        resumeSessionId: 'codex-uuid-1'
      })
    )
  })

  it('clicking idle session with a conversation id passes resumeSessionId to createTerminal', () => {
    mockState = {
      ...mockState,
      sessions: [
        makeSession({
          id: 's1',
          status: 'idle',
          cwd: '/home/user/project',
          claudeSessionId: 'claude-abc-123',
          lockedBy: null
        })
      ]
    }

    const { getByTestId } = render(<Sidebar />)
    fireEvent.click(getByTestId('session-item-s1'))

    expect(mockDispatch).toHaveBeenCalledWith({ type: 'ADD_TO_GRID', sessionId: 's1' })
    expect(window.electronAPI.createTerminal).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 's1',
        cwd: '/home/user/project',
        resumeSessionId: 'claude-abc-123'
      })
    )
  })

  it('clicking a running session does not call createTerminal', () => {
    mockState = {
      ...mockState,
      sessions: [makeSession({ id: 's1', status: 'running', cwd: '/home/user/project' })]
    }

    const { getByTestId } = render(<Sidebar />)
    fireEvent.click(getByTestId('session-item-s1'))

    expect(mockDispatch).toHaveBeenCalledWith({ type: 'ADD_TO_GRID', sessionId: 's1' })
    expect(window.electronAPI.createTerminal).not.toHaveBeenCalled()
  })

  it('clicking a locked idle session does not call createTerminal', () => {
    mockState = {
      ...mockState,
      sessions: [makeSession({ id: 's1', status: 'idle', lockedBy: 'other-instance' })]
    }

    const { getByTestId } = render(<Sidebar />)
    fireEvent.click(getByTestId('session-item-s1'))

    expect(mockDispatch).toHaveBeenCalledWith({ type: 'ADD_TO_GRID', sessionId: 's1' })
    expect(window.electronAPI.createTerminal).not.toHaveBeenCalled()
  })

  it('clicking session already in grid only sets active session, does not add to grid or create terminal', () => {
    mockState = {
      ...mockState,
      sessions: [makeSession({ id: 's1', status: 'idle' })],
      gridQueue: ['s1']
    }

    const { getByTestId } = render(<Sidebar />)
    fireEvent.click(getByTestId('session-item-s1'))

    // Should only dispatch SET_ACTIVE_SESSION, not ADD_TO_GRID
    expect(mockDispatch).toHaveBeenCalledTimes(1)
    expect(mockDispatch).toHaveBeenCalledWith({ type: 'SET_ACTIVE_SESSION', sessionId: 's1' })
    expect(window.electronAPI.createTerminal).not.toHaveBeenCalled()
  })
})
