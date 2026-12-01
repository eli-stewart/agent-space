import { useEffect } from 'react'
import { useAppState, useAppDispatch } from '../stores/app-state'

export function KeyboardShortcuts() {
  const { zoomedSessionId } = useAppState()
  const dispatch = useAppDispatch()

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (zoomedSessionId) {
          dispatch({ type: 'UNZOOM' })
        }
      }
      // Cmd+Shift+D (Mac) or Ctrl+Shift+D (Win/Linux) toggles commander mode
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key === 'd') {
        e.preventDefault()
        window.electronAPI.toggleCommander()
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [zoomedSessionId, dispatch])

  return null // Invisible component
}
