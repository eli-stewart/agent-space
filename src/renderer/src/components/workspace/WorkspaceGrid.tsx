import {
  GRID_LAYOUTS,
  areasToCSS,
  getCellNames,
  selectLayout
} from '../../../../shared/grid-layouts'
import { tokens } from '../../lib/design-tokens'
import { useAppDispatch } from '../../stores/app-state'
import { TerminalCell } from './TerminalCell'
import type { Session, CommanderMode } from '../../../../shared/types'

interface WorkspaceGridProps {
  queue: string[]
  sessions: Session[]
  exitedSessions: Set<string>
  terminalGeneration: Map<string, number>
  zoomedSessionId: string | null
  activeSessionId: string | null
  commanderMode: CommanderMode
  focusSessionId: string | null
  onClose: (sessionId: string) => void
  onZoom: (sessionId: string) => void
  onFocus: (sessionId: string) => void
  onToggleDangerous: (sessionId: string) => void
  /** Resolves a session's account label, or null when the agent has only one. */
  profileLabelFor?: (agentKind: string, profileId: string | null) => string | null
}

export function WorkspaceGrid({
  queue,
  sessions,
  exitedSessions,
  terminalGeneration,
  zoomedSessionId,
  activeSessionId,
  commanderMode,
  focusSessionId,
  onClose,
  onZoom,
  onFocus,
  onToggleDangerous,
  profileLabelFor
}: WorkspaceGridProps) {
  const dispatch = useAppDispatch()

  if (queue.length === 0) {
    return <EmptyWorkspace />
  }

  const sessionMap = new Map(sessions.map((s) => [s.id, s]))

  const handleToggleFocus = (sessionId: string) => {
    if (focusSessionId === sessionId) {
      dispatch({ type: 'SET_FOCUS_SESSION', sessionId: null })
    } else {
      dispatch({ type: 'SET_FOCUS_SESSION', sessionId })
    }
  }
  const count = selectLayout(queue.length)
  const layout = GRID_LAYOUTS[count]
  const cellNames = getCellNames(count)

  return (
    <div
      style={{
        display: 'grid',
        gridTemplateRows: layout.gridTemplateRows,
        gridTemplateColumns: layout.gridTemplateColumns,
        gridTemplateAreas: areasToCSS(layout.areas),
        width: '100%',
        height: '100%',
        gap: tokens.spacing.gridGap,
        background: tokens.bg.cellBorder
      }}
    >
      {queue.map((sessionId, i) => {
        const cellName = cellNames[i]
        if (!cellName) return null
        const session = sessionMap.get(sessionId)
        const isThisZoomed = zoomedSessionId === sessionId
        const isOtherZoomed = zoomedSessionId !== null && !isThisZoomed
        const isFocused = commanderMode === 'deep' && focusSessionId === sessionId
        const isOtherFocused =
          commanderMode === 'deep' &&
          focusSessionId !== null &&
          focusSessionId !== sessionId &&
          queue.includes(focusSessionId)

        return (
          <div
            key={`${sessionId}-${terminalGeneration.get(sessionId) || 0}`}
            style={{
              gridArea: cellName,
              overflow: 'hidden',
              // Hide if another cell is zoomed OR another cell is focused
              visibility: isOtherZoomed || isOtherFocused ? 'hidden' : 'visible',
              // Span full grid if this is zoomed OR focused
              ...(isThisZoomed || isFocused
                ? {
                    gridArea: '1 / 1 / -1 / -1',
                    zIndex: 10,
                    visibility: 'visible' as const
                  }
                : {})
            }}
          >
            <TerminalCell
              sessionId={sessionId}
              cellName={cellName}
              label={session?.name || session?.cwd.split('/').pop() || ''}
              exited={exitedSessions.has(sessionId)}
              zoomed={isThisZoomed}
              isActive={activeSessionId === sessionId}
              dangerousMode={session?.dangerousMode}
              commanderMode={commanderMode}
              isFocusSession={focusSessionId === sessionId}
              agentKind={session?.agentKind}
              profileLabel={
                session ? (profileLabelFor?.(session.agentKind, session.profileId) ?? null) : null
              }
              model={session?.model ?? null}
              onClose={onClose}
              onZoom={onZoom}
              onFocus={onFocus}
              onToggleDangerous={onToggleDangerous}
              onToggleFocus={handleToggleFocus}
            />
          </div>
        )
      })}
    </div>
  )
}

function EmptyWorkspace() {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: '100%',
        height: '100%',
        color: tokens.fg.secondary,
        fontFamily: tokens.font.ui,
        fontSize: tokens.font.sizeLarge
      }}
    >
      Click a session in the sidebar or create a new one to get started
    </div>
  )
}
