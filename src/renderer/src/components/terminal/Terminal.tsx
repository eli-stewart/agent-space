import { useEffect, useRef } from 'react'
import { Terminal as XTerm } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebglAddon } from '@xterm/addon-webgl'
import { tokens } from '../../lib/design-tokens'
import { clipboardKeyIntent, decodeOsc52 } from '../../lib/terminal-clipboard'
import '@xterm/xterm/css/xterm.css'

interface TerminalProps {
  sessionId: string
  active: boolean
}

export function Terminal({ sessionId, active }: TerminalProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<XTerm | null>(null)
  const fitAddonRef = useRef<FitAddon | null>(null)

  useEffect(() => {
    if (!containerRef.current) return
    console.log(`[terminal] mount sessionId=${sessionId}`)

    const term = new XTerm({
      fontSize: 13,
      fontFamily: tokens.font.mono,
      cursorBlink: true,
      scrollback: 5000,
      theme: tokens.terminal
    })

    const fitAddon = new FitAddon()
    term.loadAddon(fitAddon)
    term.open(containerRef.current)

    try {
      const webglAddon = new WebglAddon()
      webglAddon.onContextLoss(() => {
        console.log(`[terminal] WebGL context lost sessionId=${sessionId}, falling back to canvas`)
        webglAddon.dispose()
      })
      term.loadAddon(webglAddon)
    } catch {
      /* canvas fallback */
    }

    termRef.current = term
    fitAddonRef.current = fitAddon

    // Expose the xterm instance on the container node so e2e tests can drive
    // real selections/writes deterministically (the WebGL renderer keeps text
    // on a canvas, not in the DOM). Harmless in production — just a ref handle.
    ;(containerRef.current as unknown as { __xterm?: XTerm }).__xterm = term

    // Guard fit() to skip when dimensions haven't changed,
    // preventing unnecessary PTY resizes that cause Claude's TUI to redraw from top
    let lastCols = 0
    let lastRows = 0
    function guardedFit(): void {
      fitAddon.fit()
      if (term.cols !== lastCols || term.rows !== lastRows) {
        lastCols = term.cols
        lastRows = term.rows
        window.electronAPI.resizeTerminal({ sessionId, cols: term.cols, rows: term.rows })
      }
    }

    // Fit after a frame so the container has its final layout dimensions
    requestAnimationFrame(() => {
      guardedFit()
      console.log(
        `[terminal] initial fit sessionId=${sessionId} cols=${term.cols} rows=${term.rows}`
      )
    })

    const inputDisposable = term.onData((data) => {
      window.electronAPI.sendInput({ sessionId, data })
    })

    // Honor OSC 52 clipboard writes from remote programs (tmux, claude, vim…
    // over SSH copy via OSC 52). xterm.js ignores OSC 52 by default, which is
    // why copying text out of a remote session reported the right byte count on
    // the box but never reached the macOS clipboard.
    const oscDisposable = term.parser.registerOscHandler(52, (data) => {
      const text = decodeOsc52(data)
      if (text != null) window.electronAPI.writeClipboard(text)
      return true
    })

    // Clipboard: Cmd/Ctrl+C copies the selection. Paste is intentionally left to
    // xterm's built-in handling — the browser fires a native paste event on
    // Cmd/Ctrl+V, and handling it here as well would paste twice. Right-click
    // still pastes explicitly (no native equivalent).
    const isMac = navigator.platform.toUpperCase().includes('MAC')
    const doPaste = (): void => {
      const text = window.electronAPI.readClipboard()
      if (text) term.paste(text)
    }
    term.attachCustomKeyEventHandler((e) => {
      const intent = clipboardKeyIntent(e, isMac)
      // Only consume Cmd/Ctrl+C when there's a selection to copy; otherwise let
      // it through (e.g. Ctrl+C → SIGINT on Linux/Windows). Paste falls through.
      if (intent === 'copy' && term.hasSelection()) {
        window.electronAPI.writeClipboard(term.getSelection())
        return false
      }
      return true
    })

    // Auto-copy on mouse selection (seamless terminal UX), and right-click to paste.
    const selectionDisposable = term.onSelectionChange(() => {
      const sel = term.getSelection()
      if (sel) window.electronAPI.writeClipboard(sel)
    })
    const container = containerRef.current
    const onContextMenu = (e: MouseEvent): void => {
      e.preventDefault()
      doPaste()
    }
    container.addEventListener('contextmenu', onContextMenu)

    let hasReceivedOutput = false

    const removeOutput = window.electronAPI.onTerminalOutput((payload) => {
      if (payload.sessionId === sessionId) {
        hasReceivedOutput = true
        term.write(payload.data)
      }
    })

    // Replay any output that arrived before this listener was set up.
    // Use a short delay to give the live listener a chance to fire first.
    // If we've already received live output, skip replay to avoid duplication.
    setTimeout(() => {
      if (!hasReceivedOutput) {
        console.log(`[terminal] requesting replay sessionId=${sessionId}`)
        window.electronAPI.replayTerminal(sessionId).then((data) => {
          console.log(
            `[terminal] replay response sessionId=${sessionId} hasData=${!!data} size=${data?.length ?? 0}`
          )
          if (data && !hasReceivedOutput) term.write(data)
        })
      }
    }, 100)

    // ResizeObserver for when the grid cell changes size
    let fitTimeout: ReturnType<typeof setTimeout>
    const resizeObserver = new ResizeObserver(() => {
      clearTimeout(fitTimeout)
      // Debounce to avoid rapid resize → SIGWINCH → TUI redraw cycles
      fitTimeout = setTimeout(() => guardedFit(), 150)
    })
    resizeObserver.observe(containerRef.current)

    return () => {
      console.log(`[terminal] unmount sessionId=${sessionId}`)
      inputDisposable.dispose()
      oscDisposable.dispose()
      selectionDisposable.dispose()
      container.removeEventListener('contextmenu', onContextMenu)
      removeOutput()
      resizeObserver.disconnect()
      clearTimeout(fitTimeout)
      term.dispose()
    }
  }, [sessionId])

  useEffect(() => {
    if (active && fitAddonRef.current) {
      requestAnimationFrame(() => fitAddonRef.current?.fit())
    }
  }, [active])

  return (
    <div
      ref={containerRef}
      data-testid={`xterm-container-${sessionId}`}
      style={{ width: '100%', height: '100%', overflow: 'hidden' }}
    />
  )
}
