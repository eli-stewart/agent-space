// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, cleanup, fireEvent } from '@testing-library/react'
import { makeSession } from '../../../../shared/session-fixture'

// Mock app-state
const mockDispatch = vi.fn()
vi.mock('../../stores/app-state', () => ({
  useAppDispatch: () => mockDispatch
}))

// Mock window.electronAPI
Object.defineProperty(window, 'electronAPI', {
  value: {
    sendInput: vi.fn(),
    resizeTerminal: vi.fn(),
    onTerminalOutput: vi.fn().mockReturnValue(() => {}),
    onTerminalExit: vi.fn().mockReturnValue(() => {}),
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

import { SessionItem } from './SessionItem'

describe('SessionItem', () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('renders session name', () => {
    const session = makeSession({ name: 'My Session' })
    const { container } = render(
      <SessionItem session={session} inGrid={false} isActive={false} onClick={vi.fn()} />
    )
    expect(container.textContent).toContain('My Session')
  })

  it('renders "Unnamed Session" when name is null', () => {
    const session = makeSession({ name: null })
    const { container } = render(
      <SessionItem session={session} inGrid={false} isActive={false} onClick={vi.fn()} />
    )
    expect(container.textContent).toContain('Unnamed Session')
  })

  it('renders cwd basename', () => {
    const session = makeSession({ cwd: '/home/user/my-project' })
    const { getByTestId } = render(
      <SessionItem session={session} inGrid={false} isActive={false} onClick={vi.fn()} />
    )
    expect(getByTestId('cwd-test-id').textContent).toBe('my-project')
  })

  // The status dot doubles as the "open in grid" indicator: green when the
  // session is in the grid, grey otherwise.
  it('status dot is idle-grey when the session is not in the grid', () => {
    const session = makeSession({ status: 'running' })
    const { getByTestId } = render(
      <SessionItem session={session} inGrid={false} isActive={false} onClick={vi.fn()} />
    )
    expect(getByTestId('status-dot-test-id').style.background).toBe('rgb(72, 79, 88)') // #484f58
  })

  it('status dot is running-green when the session is in the grid', () => {
    const session = makeSession()
    const { getByTestId } = render(
      <SessionItem session={session} inGrid={true} isActive={false} onClick={vi.fn()} />
    )
    expect(getByTestId('status-dot-test-id').style.background).toBe('rgb(63, 185, 80)') // #3fb950
  })

  it('click calls onClick handler', () => {
    const onClick = vi.fn()
    const session = makeSession()
    const { getByTestId } = render(
      <SessionItem session={session} inGrid={false} isActive={false} onClick={onClick} />
    )
    fireEvent.click(getByTestId('session-item-test-id'))
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it('shows warning for non-resumable session (claudeSessionId null, status idle, has output)', () => {
    const session = makeSession({
      claudeSessionId: null,
      status: 'idle',
      lastOutputPreview: 'some output'
    })
    const { getByTestId } = render(
      <SessionItem session={session} inGrid={false} isActive={false} onClick={vi.fn()} />
    )
    expect(getByTestId('warning-test-id').textContent).toBe('Not resumable')
  })

  it('does not show warning for new session that never ran', () => {
    const session = makeSession({ claudeSessionId: null, status: 'idle', lastOutputPreview: null })
    const { queryByTestId } = render(
      <SessionItem session={session} inGrid={false} isActive={false} onClick={vi.fn()} />
    )
    expect(queryByTestId('warning-test-id')).toBeNull()
  })

  it('does not show warning when claudeSessionId is set', () => {
    const session = makeSession({ claudeSessionId: 'abc123', status: 'idle' })
    const { queryByTestId } = render(
      <SessionItem session={session} inGrid={false} isActive={false} onClick={vi.fn()} />
    )
    expect(queryByTestId('warning-test-id')).toBeNull()
  })

  it('does not show warning when status is running', () => {
    const session = makeSession({ claudeSessionId: null, status: 'running' })
    const { queryByTestId } = render(
      <SessionItem session={session} inGrid={false} isActive={false} onClick={vi.fn()} />
    )
    expect(queryByTestId('warning-test-id')).toBeNull()
  })
})
