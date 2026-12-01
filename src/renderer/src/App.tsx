import { useCallback, useEffect, useRef, useState } from 'react'
import { AppStateProvider, useAppState, useAppDispatch } from './stores/app-state'
import { Sidebar } from './components/sidebar/Sidebar'
import { WorkspaceGrid } from './components/workspace/WorkspaceGrid'
import { KeyboardShortcuts } from './components/KeyboardShortcuts'
import { StatusPoller } from './components/StatusPoller'
import { CommanderBar } from './components/commander/CommanderBar'
import { CommanderTicker } from './components/commander/CommanderTicker'
import { RecoverModal } from './components/RecoverModal'
import { AgentProfilesModal } from './components/AgentProfilesModal'
import { tokens } from './lib/design-tokens'
import { useAgents } from './lib/use-agents'
import type { AgentKind } from '../../shared/agents'

function AppContent() {
  const {
    sessions,
    gridQueue,
    exitedSessions,
    terminalGeneration,
    zoomedSessionId,
    activeSessionId,
    commanderMode,
    focusSessionId
  } = useAppState()
  const dispatch = useAppDispatch()
  // Sessions being restarted (e.g. dangerous mode toggle) — suppress exit handling
  const restartingRef = useRef<Set<string>>(new Set())
  const [accountsOpen, setAccountsOpen] = useState(false)
  const [banner, setBanner] = useState<string | null>(null)
  const [pendingHandoff, setPendingHandoff] = useState<{ sessionId: string; name: string } | null>(
    null
  )
  const { profiles } = useAgents()

  // Account labels are only worth showing when an agent has more than one.
  const profileLabelFor = useCallback(
    (agentKind: string, profileId: string | null): string | null => {
      if (!profileId) return null
      if (profiles.filter((p) => p.kind === agentKind).length < 2) return null
      return profiles.find((p) => p.id === profileId)?.label ?? null
    },
    [profiles]
  )

  // Load sessions on mount
  useEffect(() => {
    window.electronAPI.listSessions().then((sessions) => {
      dispatch({ type: 'SET_SESSIONS', sessions })
    })
  }, [dispatch])

  // Listen for terminal exits
  useEffect(() => {
    const removeExit = window.electronAPI.onTerminalExit((sessionId, _exitCode) => {
      // Skip exit handling for sessions being intentionally restarted
      if (restartingRef.current.has(sessionId)) return
      dispatch({ type: 'MARK_EXITED', sessionId })
      dispatch({
        type: 'UPDATE_SESSION',
        id: sessionId,
        fields: { status: 'idle' as const, pid: null }
      })
    })
    return removeExit
  }, [dispatch])

  // Listen for session updates from context menu
  useEffect(() => {
    const removeUpdated = window.electronAPI.onSessionUpdated((_sessionId) => {
      // Reload the session from the backend
      window.electronAPI.listSessions().then((sessions) => {
        dispatch({ type: 'SET_SESSIONS', sessions })
      })
    })
    const removeRemoved = window.electronAPI.onSessionRemoved((sessionId) => {
      dispatch({ type: 'REMOVE_SESSION', id: sessionId })
    })
    return () => {
      removeUpdated()
      removeRemoved()
    }
  }, [dispatch])

  const handleClose = (sessionId: string) => {
    console.log(`[app] handleClose sessionId=${sessionId}`)
    dispatch({ type: 'REMOVE_FROM_GRID', sessionId })
  }

  /**
   * Continue a session in a different agent.
   *
   * Forking creates a NEW session row rather than converting the existing one:
   * the source keeps its transcript link and stays resumable, so a handoff that
   * goes badly costs nothing and both can run side by side in the grid.
   */
  const handleFork = useCallback(
    async (sourceSessionId: string, agentKind: AgentKind, profileId: string) => {
      console.log(`[app] handleFork source=${sourceSessionId} to=${agentKind}/${profileId}`)
      const result = await window.electronAPI.forkSession({
        sourceSessionId,
        agentKind,
        profileId
      })
      if (!result || 'error' in result) {
        setBanner(result?.error ?? 'Fork failed')
        return
      }

      const { session, injectPrompt, warning } = result
      dispatch({ type: 'ADD_SESSION', session })
      dispatch({ type: 'ADD_TO_GRID', sessionId: session.id })
      // A degraded brief (unreadable or missing transcript) still produces a
      // usable session — say so rather than pretending the handoff was complete.
      if (warning) setBanner(`Handoff is partial: ${warning}`)

      const launch = await window.electronAPI.createTerminal({
        sessionId: session.id,
        cwd: session.cwd,
        cols: 200,
        rows: 60,
        agentKind: session.agentKind,
        profileId: session.profileId,
        model: session.model,
        // The launcher waits for the target's TUI to settle before typing this in.
        injectPrompt: injectPrompt ?? undefined
      })
      if (launch?.error) setBanner(launch.error)
      else dispatch({ type: 'UPDATE_SESSION', id: session.id, fields: { status: 'running' } })
    },
    [dispatch]
  )

  useEffect(() => {
    return window.electronAPI.onStartFork((sessionId, agentKind, profileId) => {
      void handleFork(sessionId, agentKind, profileId)
    })
  }, [handleFork])

  /**
   * A handoff brief that could not be delivered automatically, because the target
   * agent was asking something first (a directory-trust prompt, or a login that
   * needs redoing). Typing into that would be unsafe — it once selected "No, quit"
   * and killed the session — so the app says so and offers to send it on request.
   */
  useEffect(() => {
    return window.electronAPI.onHandoffPending(async (sessionId) => {
      const session = await window.electronAPI.getSession(sessionId)
      if (!session) return
      setPendingHandoff({ sessionId, name: session.name ?? 'session' })
    })
  }, [])

  const sendPendingHandoff = useCallback(async () => {
    if (!pendingHandoff) return
    const session = await window.electronAPI.getSession(pendingHandoff.sessionId)
    const prompt = session?.handoffPath
      ? `Read ${session.handoffPath}. It is a handoff brief from a previous ${
          session.originAgentKind ?? 'agent'
        } session working in this repository. Read it, then continue that work. Do not start over.`
      : null
    if (!prompt) {
      setBanner('That session has no handoff brief on file.')
      setPendingHandoff(null)
      return
    }
    const result = await window.electronAPI.injectPrompt(pendingHandoff.sessionId, prompt)
    setBanner(result?.error ? `Could not send the brief: ${result.error}` : 'Handoff brief sent.')
    setPendingHandoff(null)
  }, [pendingHandoff])

  /** Open a session created outside the grid (e.g. an account login session). */
  const handleOpenSession = useCallback(
    async (sessionId: string) => {
      const session = await window.electronAPI.getSession(sessionId)
      if (!session) return
      dispatch({ type: 'ADD_SESSION', session })
      dispatch({ type: 'ADD_TO_GRID', sessionId })
      dispatch({ type: 'SET_ACTIVE_SESSION', sessionId })
    },
    [dispatch]
  )

  // Recovery: link a chosen transcript to a session, then reopen it so the
  // restored history loads via the agent's resume flag. Kills any live (blank) PTY first.
  const handleRecoverLink = async (sessionId: string, agentSessionId: string) => {
    console.log(`[app] handleRecoverLink sessionId=${sessionId} agentSessionId=${agentSessionId}`)
    await window.electronAPI.linkTranscript(sessionId, agentSessionId)
    dispatch({
      type: 'UPDATE_SESSION',
      id: sessionId,
      fields: { agentSessionId, claudeSessionId: agentSessionId }
    })

    restartingRef.current.add(sessionId)
    await window.electronAPI.killTerminal(sessionId)
    await new Promise((resolve) => setTimeout(resolve, 300))
    dispatch({ type: 'BUMP_TERMINAL_GENERATION', sessionId })

    const session = await window.electronAPI.getSession(sessionId)
    if (!session) return
    if (!gridQueue.includes(sessionId)) dispatch({ type: 'ADD_TO_GRID', sessionId })
    await window.electronAPI.createTerminal({
      sessionId,
      cwd: session.cwd,
      cols: 200,
      rows: 60,
      resumeSessionId: agentSessionId,
      remoteHost: session.remoteHost ?? undefined,
      agentKind: session.agentKind,
      profileId: session.profileId,
      model: session.model
    })
    dispatch({ type: 'UPDATE_SESSION', id: sessionId, fields: { status: 'running' as const } })
    setTimeout(() => restartingRef.current.delete(sessionId), 1000)
  }

  const handleZoom = (sessionId: string) => {
    console.log(
      `[app] handleZoom sessionId=${sessionId} wasZoomed=${zoomedSessionId === sessionId}`
    )
    if (zoomedSessionId === sessionId) {
      dispatch({ type: 'UNZOOM' })
    } else {
      dispatch({ type: 'ZOOM', sessionId })
    }
  }

  const handleFocus = (sessionId: string) => {
    console.log(`[app] handleFocus sessionId=${sessionId}`)
    dispatch({ type: 'SET_ACTIVE_SESSION', sessionId })
  }

  const handleToggleDangerous = async (sessionId: string) => {
    const session = sessions.find((s) => s.id === sessionId)
    if (!session) return
    const dangerousMode = !session.dangerousMode
    console.log(`[app] handleToggleDangerous sessionId=${sessionId} dangerousMode=${dangerousMode}`)
    dispatch({ type: 'UPDATE_SESSION', id: sessionId, fields: { dangerousMode } })

    restartingRef.current.add(sessionId)
    const result = await window.electronAPI.restartTerminal(sessionId, dangerousMode)
    dispatch({ type: 'BUMP_TERMINAL_GENERATION', sessionId })
    if (result?.error) setBanner(result.error)
    else dispatch({ type: 'UPDATE_SESSION', id: sessionId, fields: { status: 'running' as const } })
    setTimeout(() => restartingRef.current.delete(sessionId), 1000)
  }

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        overflow: 'hidden',
        background: tokens.bg.app,
        color: tokens.fg.primary,
        fontFamily: tokens.font.ui
      }}
    >
      {/* Draggable title bar region for hiddenInset traffic lights */}
      <div
        style={{
          height: 38,
          flexShrink: 0,
          // @ts-expect-error: WebkitAppRegion is a valid Electron CSS property
          WebkitAppRegion: 'drag',
          background: tokens.bg.sidebar,
          borderBottom: `1px solid ${tokens.bg.cellBorder}`
        }}
      />
      <CommanderBar />
      {banner && (
        <div
          data-testid="app-banner"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '5px 12px',
            flexShrink: 0,
            background: 'rgba(210,153,34,0.15)',
            borderBottom: `1px solid ${tokens.status.waiting}55`,
            color: tokens.status.waiting,
            fontSize: 11
          }}
        >
          <span style={{ flex: 1 }}>{banner}</span>
          <button
            onClick={() => setBanner(null)}
            aria-label="Dismiss message"
            style={{
              background: 'transparent',
              border: 'none',
              color: 'inherit',
              cursor: 'pointer',
              fontSize: 12
            }}
          >
            {'✕'}
          </button>
        </div>
      )}
      {pendingHandoff && (
        <div
          data-testid="handoff-pending"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '5px 12px',
            flexShrink: 0,
            background: 'rgba(88,166,255,0.14)',
            borderBottom: `1px solid ${tokens.accent}55`,
            color: tokens.accent,
            fontSize: 11
          }}
        >
          <span style={{ flex: 1 }}>
            {`“${pendingHandoff.name}” is waiting on a prompt, so its handoff brief was not sent. Answer it in the terminal, then send.`}
          </span>
          <button
            onClick={() => void sendPendingHandoff()}
            data-testid="send-handoff"
            style={{
              padding: '2px 8px',
              background: tokens.accent,
              border: 'none',
              borderRadius: 3,
              color: '#fff',
              fontSize: 10,
              cursor: 'pointer'
            }}
          >
            Send brief
          </button>
          <button
            onClick={() => setPendingHandoff(null)}
            aria-label="Dismiss handoff notice"
            style={{
              background: 'transparent',
              border: 'none',
              color: 'inherit',
              cursor: 'pointer',
              fontSize: 12
            }}
          >
            {'✕'}
          </button>
        </div>
      )}
      <div style={{ display: 'flex', flex: 1, overflow: 'hidden' }}>
        <Sidebar onManageAccounts={() => setAccountsOpen(true)} />
        <main style={{ flex: 1, overflow: 'hidden' }}>
          <WorkspaceGrid
            queue={gridQueue}
            sessions={sessions}
            exitedSessions={exitedSessions}
            terminalGeneration={terminalGeneration}
            zoomedSessionId={zoomedSessionId}
            activeSessionId={activeSessionId}
            commanderMode={commanderMode}
            focusSessionId={focusSessionId}
            onClose={handleClose}
            onZoom={handleZoom}
            onFocus={handleFocus}
            onToggleDangerous={handleToggleDangerous}
            profileLabelFor={profileLabelFor}
          />
        </main>
      </div>
      <KeyboardShortcuts />
      <StatusPoller />
      <CommanderTicker />
      <RecoverModal onLink={handleRecoverLink} />
      <AgentProfilesModal
        open={accountsOpen}
        onClose={() => setAccountsOpen(false)}
        onLoginSessionCreated={handleOpenSession}
      />
    </div>
  )
}

export function App() {
  return (
    <AppStateProvider>
      <AppContent />
    </AppStateProvider>
  )
}
