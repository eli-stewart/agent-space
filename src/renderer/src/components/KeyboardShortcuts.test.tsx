// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'

const mockDispatch = vi.fn()
let mockState = {
  sessions: [],
  gridQueue: [],
  exitedSessions: new Set<string>(),
  zoomedSessionId: null as string | null,
  sidebarCollapsed: false,
  searchQuery: ''
}

vi.mock('../stores/app-state', () => ({
  useAppState: () => mockState,
  useAppDispatch: () => mockDispatch
}))

import { KeyboardShortcuts } from './KeyboardShortcuts'

describe('KeyboardShortcuts', () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
    mockState = {
      sessions: [],
      gridQueue: [],
      exitedSessions: new Set(),
      zoomedSessionId: null,
      sidebarCollapsed: false,
      searchQuery: ''
    }
  })

  it('dispatches UNZOOM when Escape pressed and zoomed', () => {
    mockState = { ...mockState, zoomedSessionId: 'session-1' }
    render(<KeyboardShortcuts />)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))

    expect(mockDispatch).toHaveBeenCalledWith({ type: 'UNZOOM' })
  })

  it('does not dispatch when Escape pressed and not zoomed', () => {
    mockState = { ...mockState, zoomedSessionId: null }
    render(<KeyboardShortcuts />)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))

    expect(mockDispatch).not.toHaveBeenCalled()
  })

  it('does not dispatch on other keys', () => {
    mockState = { ...mockState, zoomedSessionId: 'session-1' }
    render(<KeyboardShortcuts />)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }))

    expect(mockDispatch).not.toHaveBeenCalled()
  })
})
