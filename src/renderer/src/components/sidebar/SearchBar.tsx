import { useRef, useCallback } from 'react'
import { useAppDispatch } from '../../stores/app-state'
import { tokens } from '../../lib/design-tokens'

export function SearchBar() {
  const dispatch = useAppDispatch()
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const handleChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const value = e.target.value
      if (timerRef.current) clearTimeout(timerRef.current)
      timerRef.current = setTimeout(() => {
        dispatch({ type: 'SET_SEARCH', query: value })
      }, 300)
    },
    [dispatch]
  )

  return (
    <input
      type="text"
      placeholder="Search sessions... (dir: /path)"
      onChange={handleChange}
      aria-label="Search sessions"
      style={{
        width: '100%',
        padding: '6px 8px',
        background: tokens.bg.input,
        border: `1px solid ${tokens.bg.inputBorder}`,
        borderRadius: 4,
        color: tokens.fg.primary,
        fontSize: tokens.font.sizeSmall,
        fontFamily: tokens.font.ui,
        outline: 'none',
        boxSizing: 'border-box'
      }}
    />
  )
}

export function parseSearch(query: string): { text: string; dirFilter: string | null } {
  const dirMatch = query.match(/^(?:dir:|in:)(.+)$/i)
  if (dirMatch) return { text: '', dirFilter: dirMatch[1].trim() }
  return { text: query, dirFilter: null }
}
