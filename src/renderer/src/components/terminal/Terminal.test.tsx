// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'

// Mock xterm CSS import
vi.mock('@xterm/xterm/css/xterm.css', () => ({}))

// Shared mock functions referenced by tests
const mockDispose = vi.fn()
const mockOnData = vi.fn().mockReturnValue({ dispose: vi.fn() })
const mockOnResize = vi.fn().mockReturnValue({ dispose: vi.fn() })
const mockWrite = vi.fn()
const mockOpen = vi.fn()
const mockLoadAddon = vi.fn()

// Track constructor calls
const mockTerminalConstructor = vi.fn()

vi.mock('@xterm/xterm', () => {
  return {
    Terminal: class MockTerminal {
      loadAddon: ReturnType<typeof vi.fn>
      open: ReturnType<typeof vi.fn>
      onData: ReturnType<typeof vi.fn>
      onResize: ReturnType<typeof vi.fn>
      write: ReturnType<typeof vi.fn>
      dispose: ReturnType<typeof vi.fn>
      attachCustomKeyEventHandler = vi.fn()
      onSelectionChange = vi.fn().mockReturnValue({ dispose: vi.fn() })
      hasSelection = vi.fn().mockReturnValue(false)
      getSelection = vi.fn().mockReturnValue('')
      paste = vi.fn()
      parser = { registerOscHandler: vi.fn().mockReturnValue({ dispose: vi.fn() }) }

      constructor(opts: unknown) {
        mockTerminalConstructor(opts)
        this.loadAddon = mockLoadAddon
        this.open = mockOpen
        this.onData = mockOnData
        this.onResize = mockOnResize
        this.write = mockWrite
        this.dispose = mockDispose
      }
    }
  }
})

vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class MockFitAddon {
    fit = vi.fn()
  }
}))

vi.mock('@xterm/addon-webgl', () => ({
  WebglAddon: class MockWebglAddon {}
}))

// Mock ResizeObserver
const mockObserve = vi.fn()
const mockDisconnect = vi.fn()
global.ResizeObserver = class {
  observe = mockObserve
  disconnect = mockDisconnect
  unobserve = vi.fn()
} as unknown as typeof ResizeObserver

// Mock window.electronAPI
const mockSendInput = vi.fn()
const mockResizeTerminal = vi.fn()
const mockRemoveOutput = vi.fn()
const mockOnTerminalOutput = vi.fn().mockReturnValue(mockRemoveOutput)

Object.defineProperty(window, 'electronAPI', {
  value: {
    sendInput: mockSendInput,
    resizeTerminal: mockResizeTerminal,
    onTerminalOutput: mockOnTerminalOutput,
    readClipboard: vi.fn().mockReturnValue(''),
    writeClipboard: vi.fn(),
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

// Import after mocks are set up
import { Terminal } from './Terminal'

describe('Terminal', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    cleanup()
  })

  it('renders a container div', () => {
    const { container } = render(<Terminal sessionId="s1" active={true} />)
    const div = container.firstChild as HTMLDivElement
    expect(div).toBeTruthy()
    expect(div.style.width).toBe('100%')
    expect(div.style.height).toBe('100%')
  })

  it('creates XTerm instance on mount', () => {
    render(<Terminal sessionId="s1" active={true} />)
    expect(mockTerminalConstructor).toHaveBeenCalledTimes(1)
    expect(mockTerminalConstructor).toHaveBeenCalledWith(
      expect.objectContaining({
        fontSize: 13,
        cursorBlink: true,
        scrollback: 5000
      })
    )
  })

  it('calls onTerminalOutput listener on mount', () => {
    render(<Terminal sessionId="s1" active={true} />)
    expect(mockOnTerminalOutput).toHaveBeenCalledTimes(1)
    expect(mockOnTerminalOutput).toHaveBeenCalledWith(expect.any(Function))
  })

  it('calls sendInput when onData fires', () => {
    render(<Terminal sessionId="s1" active={true} />)

    // Get the onData callback that was registered
    const onDataCallback = mockOnData.mock.calls[0][0]
    onDataCallback('hello')

    expect(mockSendInput).toHaveBeenCalledWith({ sessionId: 's1', data: 'hello' })
  })

  it('disposes terminal on unmount', () => {
    const { unmount } = render(<Terminal sessionId="s1" active={true} />)
    unmount()

    expect(mockDispose).toHaveBeenCalledTimes(1)
    expect(mockRemoveOutput).toHaveBeenCalledTimes(1)
    expect(mockDisconnect).toHaveBeenCalledTimes(1)
  })
})
