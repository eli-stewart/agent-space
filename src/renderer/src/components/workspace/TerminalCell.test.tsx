// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, fireEvent } from '@testing-library/react'

// Mock xterm CSS import
vi.mock('@xterm/xterm/css/xterm.css', () => ({}))

// Mock xterm modules with proper classes
vi.mock('@xterm/xterm', () => ({
  Terminal: class MockTerminal {
    loadAddon = vi.fn()
    open = vi.fn()
    onData = vi.fn().mockReturnValue({ dispose: vi.fn() })
    onResize = vi.fn().mockReturnValue({ dispose: vi.fn() })
    write = vi.fn()
    dispose = vi.fn()
    attachCustomKeyEventHandler = vi.fn()
    onSelectionChange = vi.fn().mockReturnValue({ dispose: vi.fn() })
    hasSelection = vi.fn().mockReturnValue(false)
    getSelection = vi.fn().mockReturnValue('')
    paste = vi.fn()
    parser = { registerOscHandler: vi.fn().mockReturnValue({ dispose: vi.fn() }) }
  }
}))

vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class MockFitAddon {
    fit = vi.fn()
  }
}))

vi.mock('@xterm/addon-webgl', () => ({
  WebglAddon: class MockWebglAddon {}
}))

// Mock ResizeObserver
global.ResizeObserver = class {
  observe = vi.fn()
  disconnect = vi.fn()
  unobserve = vi.fn()
} as unknown as typeof ResizeObserver

// Mock window.electronAPI
Object.defineProperty(window, 'electronAPI', {
  value: {
    sendInput: vi.fn(),
    resizeTerminal: vi.fn(),
    readClipboard: vi.fn().mockReturnValue(''),
    writeClipboard: vi.fn(),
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

// Import after mocks
import { TerminalCell } from './TerminalCell'

describe('TerminalCell', () => {
  const defaultProps = {
    sessionId: 's1',
    cellName: 'a',
    onClose: vi.fn(),
    onZoom: vi.fn(),
    onFocus: vi.fn(),
    onToggleDangerous: vi.fn()
  }

  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    cleanup()
  })

  it('renders Terminal component', () => {
    const { getByTestId } = render(<TerminalCell {...defaultProps} />)
    const cell = getByTestId('terminal-cell-a')
    expect(cell).toBeTruthy()
  })

  it('close button appears on hover (mouseEnter)', () => {
    const { getByTestId, queryByLabelText } = render(<TerminalCell {...defaultProps} />)
    const cell = getByTestId('terminal-cell-a')

    // Not visible initially
    expect(queryByLabelText('Close terminal')).toBeNull()

    // Hover to show
    fireEvent.mouseEnter(cell)
    expect(queryByLabelText('Close terminal')).toBeTruthy()
  })

  it('close button disappears on mouseLeave', () => {
    const { getByTestId, queryByLabelText } = render(<TerminalCell {...defaultProps} />)
    const cell = getByTestId('terminal-cell-a')

    fireEvent.mouseEnter(cell)
    expect(queryByLabelText('Close terminal')).toBeTruthy()

    fireEvent.mouseLeave(cell)
    expect(queryByLabelText('Close terminal')).toBeNull()
  })

  it('clicking close calls onClose with sessionId', () => {
    const onClose = vi.fn()
    const { getByTestId, getByLabelText } = render(
      <TerminalCell {...defaultProps} onClose={onClose} />
    )
    const cell = getByTestId('terminal-cell-a')

    fireEvent.mouseEnter(cell)
    fireEvent.click(getByLabelText('Close terminal'))

    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalledWith('s1')
  })

  it('double-click on terminal area calls onZoom with sessionId', () => {
    const onZoom = vi.fn()
    const { getByTestId } = render(<TerminalCell {...defaultProps} onZoom={onZoom} />)
    fireEvent.doubleClick(getByTestId('terminal-area-a'))

    expect(onZoom).toHaveBeenCalledTimes(1)
    expect(onZoom).toHaveBeenCalledWith('s1')
  })

  it('zoom button appears on hover and calls onZoom', () => {
    const onZoom = vi.fn()
    const { getByTestId, queryByLabelText, getByLabelText } = render(
      <TerminalCell {...defaultProps} onZoom={onZoom} />
    )
    const cell = getByTestId('terminal-cell-a')

    expect(queryByLabelText('Zoom terminal')).toBeNull()

    fireEvent.mouseEnter(cell)
    fireEvent.click(getByLabelText('Zoom terminal'))

    expect(onZoom).toHaveBeenCalledWith('s1')
  })

  it('shows "Exited" badge when exited prop is true', () => {
    const { container } = render(<TerminalCell {...defaultProps} exited={true} />)
    expect(container.textContent).toContain('Exited')
  })

  it('does not show "Exited" badge when exited is false', () => {
    const { container } = render(<TerminalCell {...defaultProps} exited={false} />)
    expect(container.textContent).not.toContain('Exited')
  })

  it('does not show "Exited" badge when exited is undefined', () => {
    const { container } = render(<TerminalCell {...defaultProps} />)
    expect(container.textContent).not.toContain('Exited')
  })
})
