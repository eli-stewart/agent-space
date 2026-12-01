import { describe, it, expect } from 'vitest'
import { clipboardKeyIntent, decodeOsc52, type KeyLike } from './terminal-clipboard'

function key(partial: Partial<KeyLike>): KeyLike {
  return { type: 'keydown', metaKey: false, ctrlKey: false, shiftKey: false, key: '', ...partial }
}

describe('clipboardKeyIntent', () => {
  it('ignores non-keydown events', () => {
    expect(clipboardKeyIntent(key({ type: 'keyup', metaKey: true, key: 'c' }), true)).toBeNull()
    expect(clipboardKeyIntent(key({ type: 'keypress', metaKey: true, key: 'v' }), true)).toBeNull()
  })

  describe('macOS (meta modifier)', () => {
    it('Cmd+C → copy', () => {
      expect(clipboardKeyIntent(key({ metaKey: true, key: 'c' }), true)).toBe('copy')
    })
    it('Cmd+V → paste', () => {
      expect(clipboardKeyIntent(key({ metaKey: true, key: 'v' }), true)).toBe('paste')
    })
    it('Ctrl+C is NOT copy on mac (must stay SIGINT)', () => {
      expect(clipboardKeyIntent(key({ ctrlKey: true, key: 'c' }), true)).toBeNull()
    })
    it('uppercase key still matches', () => {
      expect(clipboardKeyIntent(key({ metaKey: true, key: 'C' }), true)).toBe('copy')
    })
  })

  describe('non-mac (ctrl modifier)', () => {
    it('Ctrl+C → copy', () => {
      expect(clipboardKeyIntent(key({ ctrlKey: true, key: 'c' }), false)).toBe('copy')
    })
    it('Ctrl+V → paste', () => {
      expect(clipboardKeyIntent(key({ ctrlKey: true, key: 'v' }), false)).toBe('paste')
    })
    it('Cmd+C is NOT copy on non-mac', () => {
      expect(clipboardKeyIntent(key({ metaKey: true, key: 'c' }), false)).toBeNull()
    })
  })

  it('Shift+Insert → paste on any platform', () => {
    expect(clipboardKeyIntent(key({ shiftKey: true, key: 'Insert' }), true)).toBe('paste')
    expect(clipboardKeyIntent(key({ shiftKey: true, key: 'Insert' }), false)).toBe('paste')
  })

  it('plain keys and other modifier combos are null', () => {
    expect(clipboardKeyIntent(key({ key: 'c' }), true)).toBeNull()
    expect(clipboardKeyIntent(key({ metaKey: true, key: 'a' }), true)).toBeNull()
    expect(clipboardKeyIntent(key({ metaKey: true, key: 'x' }), true)).toBeNull()
    expect(clipboardKeyIntent(key({ ctrlKey: true, key: 'z' }), false)).toBeNull()
  })
})

describe('decodeOsc52 (remote clipboard copy)', () => {
  const b64 = (s: string): string => Buffer.from(s, 'utf-8').toString('base64')

  it('decodes a "c;<base64>" payload', () => {
    expect(decodeOsc52(`c;${b64('hello from box')}`)).toBe('hello from box')
  })

  it('handles multi-target selection prefixes (e.g. "cp;…")', () => {
    expect(decodeOsc52(`cp;${b64('multi')}`)).toBe('multi')
  })

  it('decodes UTF-8 correctly', () => {
    expect(decodeOsc52(`c;${b64('café — 日本語')}`)).toBe('café — 日本語')
  })

  it('returns null for a clipboard read request', () => {
    expect(decodeOsc52('c;?')).toBeNull()
  })

  it('returns null for empty or malformed payloads', () => {
    expect(decodeOsc52('c;')).toBeNull()
    expect(decodeOsc52('c;not!!base64')).toBeNull()
  })
})
