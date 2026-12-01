import { useEffect } from 'react'
import { useAppDispatch } from '../../stores/app-state'
import type { CommanderMode } from '../../../../shared/types'

export function CommanderTicker() {
  const dispatch = useAppDispatch()

  useEffect(() => {
    // Load initial state
    window.electronAPI
      .getCommanderState()
      .then(({ mode, remaining }: { mode: CommanderMode; remaining: number }) => {
        dispatch({ type: 'SET_COMMANDER_MODE', mode })
        dispatch({ type: 'COMMANDER_TICK', remaining })
      })

    // Subscribe to ticks from main process
    const removeTick = window.electronAPI.onCommanderTick((mode: string, remaining: number) => {
      dispatch({ type: 'SET_COMMANDER_MODE', mode: mode as CommanderMode })
      dispatch({ type: 'COMMANDER_TICK', remaining })
    })

    return removeTick
  }, [dispatch])

  return null
}
