/**
 * Pure decision logic for terminal clipboard shortcuts, split out so every
 * branch (platform, modifier, selection) is unit-testable without xterm.
 */

export type ClipboardIntent = 'copy' | 'paste' | null

export interface KeyLike {
  type: string
  metaKey: boolean
  ctrlKey: boolean
  shiftKey: boolean
  key: string
}

/**
 * Classify a keyboard event as a copy/paste intent.
 *
 * - macOS uses Cmd (meta); other platforms use Ctrl.
 * - Shift+Insert always pastes (classic terminal binding).
 * - On non-mac, Ctrl+C maps to 'copy' — the caller only consumes it when there
 *   is a selection, otherwise it must fall through so Ctrl+C still sends SIGINT.
 * - On mac, Ctrl+C is NOT a copy (meta is the copy modifier), so it falls
 *   through to SIGINT as expected.
 */
export function clipboardKeyIntent(e: KeyLike, isMac: boolean): ClipboardIntent {
  if (e.type !== 'keydown') return null
  if (e.shiftKey && e.key === 'Insert') return 'paste'
  const mod = isMac ? e.metaKey : e.ctrlKey
  if (!mod) return null
  const key = e.key.toLowerCase()
  if (key === 'c') return 'copy'
  if (key === 'v') return 'paste'
  return null
}

/**
 * Decode an OSC 52 clipboard payload (`Pc;<base64>`) to text. Remote programs
 * (tmux, vim, claude over SSH) use OSC 52 to set the local clipboard; xterm.js
 * ignores it by default. Returns null for read requests (`?`) or malformed data.
 */
export function decodeOsc52(data: string): string | null {
  const semi = data.indexOf(';')
  const payload = semi >= 0 ? data.slice(semi + 1) : data
  if (!payload || payload === '?') return null
  try {
    const bin = atob(payload)
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0))
    return new TextDecoder().decode(bytes)
  } catch {
    return null
  }
}
