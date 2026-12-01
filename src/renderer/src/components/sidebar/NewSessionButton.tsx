import { useState } from 'react'
import { useAppDispatch } from '../../stores/app-state'
import { tokens } from '../../lib/design-tokens'
import { useAgents } from '../../lib/use-agents'
import { AGENT_KINDS, AGENT_LABELS, type AgentKind } from '../../../../shared/agents'

interface NewSessionButtonProps {
  onManageAccounts?: () => void
}

const REMOTE_HOST_KEY = 'agentspace.remoteHost'

const remoteInputStyle: React.CSSProperties = {
  width: '100%',
  boxSizing: 'border-box',
  padding: '4px 6px',
  background: tokens.bg.cell,
  border: `1px solid ${tokens.bg.cellBorder}`,
  borderRadius: 3,
  color: tokens.fg.primary,
  fontSize: tokens.font.sizeSmall,
  fontFamily: tokens.font.ui
}

export function NewSessionButton({ onManageAccounts }: NewSessionButtonProps) {
  const dispatch = useAppDispatch()
  const [dangerousNewSession, setDangerousNewSession] = useState(false)

  // Agent / account / model selection for the next session.
  const { catalog, profilesFor } = useAgents()
  const [agentKind, setAgentKind] = useState<AgentKind>('claude')
  const [profileId, setProfileId] = useState<string | null>(null)
  const [model, setModel] = useState('')
  const [launchError, setLaunchError] = useState<string | null>(null)

  // Remote launcher state
  const [remoteOpen, setRemoteOpen] = useState(false)
  const [remoteLoading, setRemoteLoading] = useState(false)
  const [remoteHost, setRemoteHost] = useState(() => localStorage.getItem(REMOTE_HOST_KEY) ?? '')
  const [reposDir, setReposDir] = useState('repos')
  const [repos, setRepos] = useState<string[]>([])
  const [remoteError, setRemoteError] = useState<string | null>(null)
  const [filter, setFilter] = useState('')

  const agentProfiles = profilesFor(agentKind)
  const entry = catalog.find((c) => c.kind === agentKind)
  const effectiveProfileId =
    profileId && agentProfiles.some((p) => p.id === profileId)
      ? profileId
      : ((agentProfiles.find((p) => p.isDefault) ?? agentProfiles[0])?.id ?? null)

  const startSession = async (cwd: string, host: string | null) => {
    setLaunchError(null)
    const session = await window.electronAPI.createSession(cwd, host, {
      agentKind,
      profileId: effectiveProfileId,
      model: model.trim() || null,
      // Recorded on the row at creation, so ⚡ is part of the session rather than
      // a flag the next reopen forgets. ADD_SESSION reads it back.
      dangerousMode: dangerousNewSession
    })
    dispatch({ type: 'ADD_SESSION', session })
    dispatch({ type: 'ADD_TO_GRID', sessionId: session.id })

    const result = await window.electronAPI.createTerminal({
      sessionId: session.id,
      cwd,
      cols: 80,
      rows: 24,
      dangerousMode: dangerousNewSession,
      remoteHost: host ?? undefined,
      agentKind,
      profileId: effectiveProfileId,
      model: model.trim() || null
    })
    // A missing CLI or a lock conflict comes back as an error rather than a pid;
    // surface it instead of leaving an empty terminal cell with no explanation.
    if (result?.error) setLaunchError(result.error)
  }

  const handleClick = async () => {
    const cwd = await window.electronAPI.openDirectory()
    if (!cwd) return
    await startSession(cwd, null)
  }

  const loadRepos = async () => {
    const host = remoteHost.trim()
    if (!host) return
    localStorage.setItem(REMOTE_HOST_KEY, host)
    setRemoteLoading(true)
    setRemoteError(null)
    const result = await window.electronAPI.listRemoteRepos(host)
    setReposDir(result.reposDir)
    setRepos(result.repos)
    setRemoteError(result.error)
    setRemoteLoading(false)
  }

  const toggleRemote = async () => {
    setRemoteOpen(!remoteOpen)
    if (remoteOpen) return
    setFilter('')
    setRepos([])
    await loadRepos()
  }

  const handlePickRepo = async (repo: string) => {
    if (!remoteHost) return
    setRemoteOpen(false)
    await startSession(`~/${reposDir}/${repo}`, remoteHost.trim())
  }

  const filteredRepos = filter
    ? repos.filter((r) => r.toLowerCase().includes(filter.toLowerCase()))
    : repos

  return (
    <div style={{ position: 'relative', display: 'flex', flexDirection: 'column', gap: 4 }}>
      {/* Agent selector — which CLI drives the next session */}
      <div style={{ display: 'flex', gap: 2 }} role="group" aria-label="Agent">
        {AGENT_KINDS.map((kind) => {
          const kindEntry = catalog.find((c) => c.kind === kind)
          const installed = kindEntry?.installed ?? true
          const selected = kind === agentKind
          return (
            <button
              key={kind}
              onClick={() => {
                setAgentKind(kind)
                setProfileId(null)
                setModel('')
                setLaunchError(null)
              }}
              aria-pressed={selected}
              data-testid={`agent-select-${kind}`}
              title={
                installed
                  ? `Start sessions with ${AGENT_LABELS[kind]}`
                  : `${AGENT_LABELS[kind]} CLI not installed — ${kindEntry?.installHint ?? ''}`
              }
              style={{
                flex: 1,
                padding: '3px 0',
                background: selected ? `${tokens.agent[kind]}33` : 'rgba(255,255,255,0.05)',
                border: `1px solid ${selected ? tokens.agent[kind] : 'transparent'}`,
                borderRadius: 3,
                color: selected ? tokens.agent[kind] : tokens.fg.secondary,
                fontSize: 10,
                fontFamily: tokens.font.ui,
                cursor: 'pointer',
                // Dimmed, not disabled: selecting an uninstalled agent shows the
                // install command, which is more useful than an inert button.
                opacity: installed ? 1 : 0.45
              }}
            >
              {AGENT_LABELS[kind]}
              {!installed && ' ⚠'}
            </button>
          )
        })}
      </div>

      {/* Account + model for the selected agent */}
      <div style={{ display: 'flex', gap: 2 }}>
        <select
          value={effectiveProfileId ?? ''}
          onChange={(e) => setProfileId(e.target.value || null)}
          aria-label="Account"
          data-testid="profile-select"
          style={{
            flex: 1,
            minWidth: 0,
            padding: '2px 4px',
            background: tokens.bg.input,
            border: `1px solid ${tokens.bg.inputBorder}`,
            borderRadius: 3,
            color: tokens.fg.primary,
            fontSize: 10,
            fontFamily: tokens.font.ui
          }}
        >
          {agentProfiles.map((profile) => (
            <option key={profile.id} value={profile.id}>
              {profile.label}
              {profile.authStatus === 'logged-out' ? ' (not signed in)' : ''}
            </option>
          ))}
        </select>
        <input
          value={model}
          onChange={(e) => setModel(e.target.value)}
          placeholder={entry?.defaultModels[0] ? `model (${entry.defaultModels[0]})` : 'model'}
          aria-label="Model"
          list={`models-${agentKind}`}
          style={{
            width: 92,
            padding: '2px 4px',
            background: tokens.bg.input,
            border: `1px solid ${tokens.bg.inputBorder}`,
            borderRadius: 3,
            color: tokens.fg.primary,
            fontSize: 10,
            fontFamily: tokens.font.mono
          }}
        />
        {/* Free text with suggestions: new model aliases ship faster than this app. */}
        <datalist id={`models-${agentKind}`}>
          {(entry?.defaultModels ?? []).map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
        <button
          onClick={onManageAccounts}
          aria-label="Manage accounts"
          title="Manage agent accounts and logins"
          style={{
            width: 22,
            padding: 0,
            background: 'rgba(255,255,255,0.08)',
            border: 'none',
            borderRadius: 3,
            color: tokens.fg.secondary,
            fontSize: 11,
            cursor: 'pointer'
          }}
        >
          {'⚙'}
        </button>
      </div>

      <div style={{ display: 'flex', gap: 4 }}>
        <button
          onClick={handleClick}
          aria-label="New session"
          data-testid="new-session-button"
          style={{
            flex: 1,
            padding: '6px 8px',
            background: tokens.accent,
            border: 'none',
            borderRadius: 4,
            color: '#fff',
            fontSize: tokens.font.sizeSmall,
            fontFamily: tokens.font.ui,
            cursor: 'pointer'
          }}
        >
          {`+ New ${AGENT_LABELS[agentKind]} Session`}
        </button>
        <button
          onClick={toggleRemote}
          aria-label="New remote session"
          title="Launch a session on the remote box (persists in tmux)"
          style={{
            width: 28,
            padding: 0,
            background: remoteOpen ? tokens.accent : 'rgba(255,255,255,0.08)',
            border: 'none',
            borderRadius: 4,
            color: remoteOpen ? '#fff' : tokens.fg.secondary,
            fontSize: 13,
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center'
          }}
        >
          {'☁'}
        </button>
        <button
          onClick={() => setDangerousNewSession(!dangerousNewSession)}
          // Deliberately does not contain "new session": getByLabel matches by
          // substring, so that phrasing made the primary button ambiguous.
          aria-label="Toggle dangerous mode"
          data-testid="dangerous-toggle"
          title={
            dangerousNewSession
              ? 'New sessions will use dangerous mode'
              : 'Click to enable dangerous mode for new sessions'
          }
          style={{
            width: 28,
            padding: 0,
            background: dangerousNewSession ? '#d32f2f' : 'rgba(255,255,255,0.08)',
            border: 'none',
            borderRadius: 4,
            color: dangerousNewSession ? '#fff' : tokens.fg.secondary,
            fontSize: 12,
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            transition: 'background 0.15s ease'
          }}
        >
          {'⚡'}
        </button>
      </div>

      {entry && !entry.installed && (
        <div
          data-testid="install-hint"
          style={{
            padding: '4px 6px',
            background: 'rgba(210,153,34,0.12)',
            border: `1px solid ${tokens.status.waiting}55`,
            borderRadius: 3,
            color: tokens.status.waiting,
            fontSize: 10,
            fontFamily: tokens.font.mono,
            wordBreak: 'break-all'
          }}
        >
          {entry.displayName} CLI not found. Install: {entry.installHint}
        </div>
      )}

      {launchError && (
        <div
          data-testid="launch-error"
          style={{
            padding: '4px 6px',
            background: 'rgba(248,81,73,0.12)',
            border: `1px solid ${tokens.status.locked}55`,
            borderRadius: 3,
            color: '#e57373',
            fontSize: 10,
            fontFamily: tokens.font.ui
          }}
        >
          {launchError}
        </div>
      )}

      {remoteOpen && (
        <div
          style={{
            position: 'absolute',
            top: '100%',
            left: 0,
            right: 0,
            marginTop: 4,
            background: tokens.bg.sidebar,
            border: `1px solid ${tokens.bg.cellBorder}`,
            borderRadius: 4,
            zIndex: 50,
            maxHeight: 320,
            display: 'flex',
            flexDirection: 'column',
            boxShadow: '0 6px 20px rgba(0,0,0,0.4)'
          }}
        >
          <div style={{ padding: '6px 8px', borderBottom: `1px solid ${tokens.bg.cellBorder}` }}>
            <input
              aria-label="Remote host"
              autoFocus={!remoteHost}
              value={remoteHost}
              onChange={(e) => setRemoteHost(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && loadRepos()}
              placeholder="user@host, then Enter"
              style={{ ...remoteInputStyle, marginBottom: 4 }}
            />
            {/* Remote sessions use the box's own login, not a local account. */}
            <div style={{ fontSize: 9, color: tokens.fg.placeholder, marginBottom: 4 }}>
              Runs {AGENT_LABELS[agentKind]} with the remote box&apos;s own login
            </div>
            <input
              autoFocus={!!remoteHost}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Filter repos..."
              style={remoteInputStyle}
            />
          </div>
          <div style={{ overflowY: 'auto' }}>
            {remoteLoading && (
              <div
                style={{ padding: 10, fontSize: tokens.font.sizeSmall, color: tokens.fg.secondary }}
              >
                Connecting...
              </div>
            )}
            {!remoteLoading && remoteError && (
              <div style={{ padding: 10, fontSize: 11, color: '#e57373', whiteSpace: 'pre-wrap' }}>
                {remoteError}
              </div>
            )}
            {!remoteLoading && !remoteError && remoteHost && filteredRepos.length === 0 && (
              <div
                style={{ padding: 10, fontSize: tokens.font.sizeSmall, color: tokens.fg.secondary }}
              >
                No repos found
              </div>
            )}
            {!remoteLoading &&
              filteredRepos.map((repo) => (
                <button
                  key={repo}
                  onClick={() => handlePickRepo(repo)}
                  style={{
                    display: 'block',
                    width: '100%',
                    textAlign: 'left',
                    padding: '5px 10px',
                    background: 'transparent',
                    border: 'none',
                    color: tokens.fg.primary,
                    fontSize: tokens.font.sizeSmall,
                    fontFamily: tokens.font.mono,
                    cursor: 'pointer'
                  }}
                  onMouseEnter={(e) =>
                    (e.currentTarget.style.background = 'rgba(255,255,255,0.06)')
                  }
                  onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
                >
                  {repo}
                </button>
              ))}
          </div>
        </div>
      )}
    </div>
  )
}
