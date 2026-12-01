import { useEffect, useRef } from 'react'
import { useAppDispatch, useAppState } from '../stores/app-state'
import type { SessionStatus } from '../../../shared/types'

export function computeStatus(lastOutputTime: number | null, isAlive: boolean): SessionStatus {
  if (!isAlive) return 'idle'
  // Process is alive — at minimum it's waiting for something
  if (!lastOutputTime) return 'waiting'
  const elapsed = Date.now() - lastOutputTime
  if (elapsed < 2000) return 'running'
  // Alive but no recent output = waiting (for user input or processing)
  return 'waiting'
}

export function StatusPoller() {
  const dispatch = useAppDispatch()
  const { commanderMode, sessions } = useAppState()

  // Use refs so the interval callback always reads the latest values
  // without needing them as useEffect dependencies (which would cause
  // the interval to be torn down and recreated on every status poll).
  const commanderModeRef = useRef(commanderMode)
  commanderModeRef.current = commanderMode
  const sessionsRef = useRef(sessions)
  sessionsRef.current = sessions

  const prevStatusesRef = useRef<Record<string, SessionStatus>>({})

  useEffect(() => {
    const interval = setInterval(async () => {
      try {
        const rawStatuses = await window.electronAPI.getStatuses()
        const statuses: Record<string, SessionStatus> = {}
        for (const [id, info] of Object.entries(rawStatuses)) {
          const { lastOutputTime, isAlive } = info as {
            lastOutputTime: number | null
            isAlive: boolean
          }
          statuses[id] = computeStatus(lastOutputTime, isAlive)
        }
        dispatch({ type: 'UPDATE_STATUSES', statuses })

        // In deep commander mode, detect status transitions and enqueue notifications
        if (commanderModeRef.current === 'deep') {
          const prev = prevStatusesRef.current
          for (const [id, newStatus] of Object.entries(statuses)) {
            const oldStatus = prev[id]
            if (oldStatus === 'running' && (newStatus === 'idle' || newStatus === 'waiting')) {
              const sessionName = sessionsRef.current.find((s) => s.id === id)?.name || 'Unknown'
              dispatch({
                type: 'ENQUEUE_NOTIFICATION',
                notification: {
                  id: `${id}-${Date.now()}`,
                  sessionId: id,
                  sessionName,
                  type: newStatus === 'idle' ? 'completed' : 'needs-attention',
                  timestamp: Date.now()
                }
              })
            }
          }
        }

        prevStatusesRef.current = statuses
      } catch {
        // Ignore polling errors
      }
    }, 1000)

    return () => clearInterval(interval)
  }, [dispatch])

  return null
}
