import { useAppState, useAppDispatch } from '../../stores/app-state'
import { SessionItem } from './SessionItem'
import { SearchBar, parseSearch } from './SearchBar'
import { NewSessionButton } from './NewSessionButton'
import { tokens } from '../../lib/design-tokens'
import { useAgents } from '../../lib/use-agents'

interface SidebarProps {
  onManageAccounts?: () => void
}

export function Sidebar({ onManageAccounts }: SidebarProps = {}) {
  const { sessions, gridQueue, sidebarCollapsed, searchQuery, activeSessionId } = useAppState()
  const dispatch = useAppDispatch()
  const { profiles } = useAgents()

  // Only show an account on a session badge when the agent actually has more than
  // one — otherwise "Claude · Claude (default)" is noise on every row.
  const profileLabelFor = (agentKind: string, profileId: string | null): string | null => {
    if (!profileId) return null
    if (profiles.filter((p) => p.kind === agentKind).length < 2) return null
    return profiles.find((p) => p.id === profileId)?.label ?? null
  }

  const { text, dirFilter } = parseSearch(searchQuery)

  const filteredSessions = (() => {
    if (dirFilter) {
      return sessions.filter((s) => s.cwd.startsWith(dirFilter))
    }
    if (text) {
      const lower = text.toLowerCase()
      return sessions.filter(
        (s) => s.name?.toLowerCase().includes(lower) || s.cwd.toLowerCase().includes(lower)
      )
    }
    return sessions
  })()

  // Sort by updatedAt DESC
  const sortedSessions = [...filteredSessions].sort(
    (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
  )

  const handleSessionClick = (sessionId: string) => {
    const alreadyInGrid = gridQueue.includes(sessionId)
    const session = sessions.find((s) => s.id === sessionId)
    const willSpawn = !!(
      session &&
      session.status === 'idle' &&
      !session.lockedBy &&
      !alreadyInGrid
    )
    console.log(
      `[sidebar] handleSessionClick sessionId=${sessionId} alreadyInGrid=${alreadyInGrid} willSpawn=${willSpawn}`
    )

    dispatch({ type: 'SET_ACTIVE_SESSION', sessionId })

    // If already in grid, don't re-add
    if (alreadyInGrid) return
    dispatch({ type: 'ADD_TO_GRID', sessionId })

    // If session is idle and not locked, spawn a terminal (with optional resume)
    if (willSpawn) {
      window.electronAPI.createTerminal({
        sessionId,
        cwd: session!.cwd,
        cols: 80,
        rows: 24,
        // Remote sessions reattach via tmux, not by a resume flag.
        resumeSessionId: session!.remoteHost ? undefined : (session!.agentSessionId ?? undefined),
        remoteHost: session!.remoteHost ?? undefined,
        // Reopen under the same agent + account + model the session was created with.
        agentKind: session!.agentKind,
        profileId: session!.profileId,
        model: session!.model
      })
    }
  }

  if (sidebarCollapsed) {
    return (
      <div
        data-testid="sidebar-collapsed"
        style={{
          width: tokens.spacing.sidebarCollapsed,
          background: tokens.bg.sidebar,
          borderRight: `1px solid ${tokens.bg.cellBorder}`,
          cursor: 'pointer',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          paddingTop: tokens.spacing.padding
        }}
        onClick={() => dispatch({ type: 'TOGGLE_SIDEBAR' })}
      >
        {sortedSessions.map((s) => (
          <div
            key={s.id}
            data-testid={`dot-${s.id}`}
            style={{
              width: 8,
              height: 8,
              borderRadius: '50%',
              background: gridQueue.includes(s.id) ? tokens.status.running : tokens.status.idle,
              marginBottom: 6
            }}
          />
        ))}
      </div>
    )
  }

  return (
    <div
      data-testid="sidebar"
      style={{
        width: tokens.spacing.sidebarWidth,
        background: tokens.bg.sidebar,
        borderRight: `1px solid ${tokens.bg.cellBorder}`,
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden'
      }}
    >
      <div style={{ padding: tokens.spacing.padding }}>
        <div style={{ marginBottom: 8 }}>
          <NewSessionButton onManageAccounts={onManageAccounts} />
          <button
            onClick={() => window.electronAPI.newWindow()}
            aria-label="New window"
            style={{
              width: '100%',
              marginTop: 4,
              padding: '4px 8px',
              background: 'transparent',
              border: `1px solid ${tokens.bg.cellBorder}`,
              borderRadius: 4,
              color: tokens.fg.secondary,
              fontSize: 11,
              fontFamily: tokens.font.ui,
              cursor: 'pointer',
              whiteSpace: 'nowrap'
            }}
          >
            New Window
          </button>
        </div>
        <SearchBar />
      </div>
      <div style={{ flex: 1, overflowY: 'auto' }}>
        {sortedSessions.map((s) => (
          <SessionItem
            key={s.id}
            session={s}
            inGrid={gridQueue.includes(s.id)}
            isActive={activeSessionId === s.id}
            profileLabel={profileLabelFor(s.agentKind, s.profileId)}
            onClick={() => handleSessionClick(s.id)}
          />
        ))}
      </div>
    </div>
  )
}
