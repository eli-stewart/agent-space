// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, cleanup, fireEvent, act } from '@testing-library/react'
import { parseSearch } from './SearchBar'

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

import { SearchBar } from './SearchBar'

describe('SearchBar', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
    vi.useRealTimers()
  })

  it('renders input field', () => {
    const { getByLabelText } = render(<SearchBar />)
    expect(getByLabelText('Search sessions')).toBeTruthy()
  })

  it('dispatches SET_SEARCH on input change (after debounce)', () => {
    const { getByLabelText } = render(<SearchBar />)
    const input = getByLabelText('Search sessions')

    fireEvent.change(input, { target: { value: 'hello' } })

    // Should not dispatch immediately
    expect(mockDispatch).not.toHaveBeenCalled()

    // Advance past debounce
    act(() => {
      vi.advanceTimersByTime(300)
    })

    expect(mockDispatch).toHaveBeenCalledTimes(1)
    expect(mockDispatch).toHaveBeenCalledWith({ type: 'SET_SEARCH', query: 'hello' })
  })

  it('dir: prefix is handled by parseSearch', () => {
    const result = parseSearch('dir:/home/user/project')
    expect(result.dirFilter).toBe('/home/user/project')
    expect(result.text).toBe('')
  })

  it('in: prefix is handled by parseSearch', () => {
    const result = parseSearch('in:/tmp/work')
    expect(result.dirFilter).toBe('/tmp/work')
    expect(result.text).toBe('')
  })

  it('plain text returns text and null dirFilter', () => {
    const result = parseSearch('my-session')
    expect(result.text).toBe('my-session')
    expect(result.dirFilter).toBeNull()
  })
})
