import { useState } from 'react'
import { AGENT_KINDS, AGENT_LABELS, type AgentKind } from '../../../shared/agents'
import { tokens } from '../lib/design-tokens'
import { useAgents, type ProfileInfo } from '../lib/use-agents'

interface AgentProfilesModalProps {
  open: boolean
  onClose: () => void
  /** Opens the login session that gets created, so the user can complete it. */
  onLoginSessionCreated: (sessionId: string) => void
}

const STATUS_COLOR: Record<ProfileInfo['authStatus'], string> = {
  'logged-in': tokens.status.running,
  'logged-out': tokens.status.locked,
  expired: tokens.status.locked,
  unknown: tokens.status.waiting
}

const STATUS_LABEL: Record<ProfileInfo['authStatus'], string> = {
  'logged-in': 'signed in',
  'logged-out': 'not signed in',
  // Only shown when a credential store says so unambiguously; an expired access
  // token that the CLI can refresh on its own is not reported here.
  expired: 'sign-in expired',
  unknown: 'unknown'
}

/**
 * Manage the accounts sessions can run under.
 *
 * Adding an account creates an isolated config directory; signing in opens a real
 * terminal session running that CLI's own login flow against it. The app never
 * handles credentials — each CLI writes its own into the directory it was pointed
 * at, which is exactly why two Claude logins can coexist.
 *
 * That directory trick is not equally effective for every CLI — Claude and Codex
 * isolate credentials completely, Cursor keeps its login in the keychain and so
 * shares one identity across accounts — so each agent's real isolation level and
 * its workaround are surfaced inline rather than glossed over.
 */
export function AgentProfilesModal({
  open,
  onClose,
  onLoginSessionCreated
}: AgentProfilesModalProps): React.ReactElement | null {
  const { catalog, profiles, refresh } = useAgents()
  const [addingKind, setAddingKind] = useState<AgentKind | null>(null)
  const [newLabel, setNewLabel] = useState('')
  const [apiKeyEnv, setApiKeyEnv] = useState('')
  const [notice, setNotice] = useState<string | null>(null)
  const [importing, setImporting] = useState(false)

  if (!open) return null

  const importExisting = async (): Promise<void> => {
    setImporting(true)
    try {
      const { imported } = await window.electronAPI.importExistingSessions()
      setNotice(
        imported > 0
          ? `Imported ${imported} conversation${imported === 1 ? '' : 's'}.`
          : 'Nothing new to import — every conversation is already listed.'
      )
    } finally {
      setImporting(false)
    }
  }

  const submitAdd = async (): Promise<void> => {
    if (!addingKind || !newLabel.trim()) return
    const result = await window.electronAPI.addAgentProfile({
      kind: addingKind,
      label: newLabel.trim(),
      apiKeyEnv: apiKeyEnv.trim() || undefined
    })
    setAddingKind(null)
    setNewLabel('')
    setApiKeyEnv('')
    refresh()
    if (result?.error) setNotice(result.error)
    else setNotice('Account added. Use "Sign in" to authenticate it.')
  }

  const signIn = async (profile: ProfileInfo): Promise<void> => {
    const result = await window.electronAPI.startAgentLogin(profile.id)
    if (result?.error) {
      setNotice(result.error)
      return
    }
    if (result?.session) {
      onLoginSessionCreated(result.session.id)
      onClose()
    }
    if (result?.hint) setNotice(result.hint)
  }

  return (
    <div
      role="dialog"
      aria-label="Agent accounts"
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0,0,0,0.6)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 200
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 620,
          maxHeight: '80vh',
          overflowY: 'auto',
          background: tokens.bg.sidebar,
          border: `1px solid ${tokens.bg.cellBorder}`,
          borderRadius: 6,
          padding: 16,
          fontFamily: tokens.font.ui,
          color: tokens.fg.primary
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', marginBottom: 4 }}>
          <h2 style={{ flex: 1, margin: 0, fontSize: tokens.font.sizeLarge }}>Agent accounts</h2>
          <button
            onClick={onClose}
            aria-label="Close"
            style={{
              background: 'transparent',
              border: 'none',
              color: tokens.fg.secondary,
              fontSize: 14,
              cursor: 'pointer'
            }}
          >
            {'✕'}
          </button>
        </div>
        <p style={{ margin: '0 0 10px', fontSize: 11, color: tokens.fg.secondary }}>
          Sessions pick an account at launch, so you can run two Claude accounts side by side. How
          completely an account separates credentials depends on the CLI — see the notes below.
        </p>

        {/* Importing past conversations is opt-in: doing it automatically buried a
            fresh install under hundreds of old sessions. */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            marginBottom: 12,
            padding: '6px 8px',
            background: tokens.bg.cell,
            border: `1px solid ${tokens.bg.cellBorder}`,
            borderRadius: 4
          }}
        >
          <div style={{ flex: 1, fontSize: 10, color: tokens.fg.secondary, lineHeight: 1.4 }}>
            Past conversations are not imported automatically. Pull them in from every account when
            you want them.
          </div>
          <button
            onClick={importExisting}
            disabled={importing}
            data-testid="import-existing"
            style={{ ...smallButton(tokens.accent), opacity: importing ? 0.6 : 1 }}
          >
            {importing ? 'Importing…' : 'Import existing conversations'}
          </button>
        </div>

        {notice && (
          <div
            style={{
              marginBottom: 10,
              padding: '6px 8px',
              background: 'rgba(88,166,255,0.12)',
              border: `1px solid ${tokens.accent}55`,
              borderRadius: 4,
              fontSize: 11
            }}
          >
            {notice}
          </div>
        )}

        {AGENT_KINDS.map((kind) => {
          const entry = catalog.find((c) => c.kind === kind)
          const kindProfiles = profiles.filter((p) => p.kind === kind)
          return (
            <section key={kind} style={{ marginBottom: 16 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                <span
                  style={{
                    color: tokens.agent[kind],
                    fontSize: tokens.font.sizeBase,
                    fontWeight: 600
                  }}
                >
                  {AGENT_LABELS[kind]}
                </span>
                {entry && !entry.installed && (
                  <span
                    style={{
                      fontSize: 10,
                      color: tokens.status.waiting,
                      fontFamily: tokens.font.mono
                    }}
                  >
                    not installed — {entry.installHint}
                  </span>
                )}
                {entry?.authIsolation === 'complete' && (
                  <span style={{ fontSize: 10, color: tokens.status.running }}>
                    fully isolated logins
                  </span>
                )}
              </div>

              {/* Not every CLI can actually separate credentials by directory.
                  Saying so up front beats letting an "account" silently share a
                  login with every other account for that agent. */}
              {entry?.authNote && (
                <div
                  style={{
                    marginBottom: 6,
                    padding: '4px 7px',
                    background: 'rgba(210,153,34,0.10)',
                    border: `1px solid ${tokens.status.waiting}44`,
                    borderRadius: 4,
                    fontSize: 10,
                    color: tokens.status.waiting,
                    lineHeight: 1.4
                  }}
                >
                  {entry.authNote}
                </div>
              )}

              {kindProfiles.map((profile) => (
                <div
                  key={profile.id}
                  data-testid={`profile-row-${profile.id}`}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '5px 8px',
                    marginBottom: 3,
                    background: tokens.bg.cell,
                    border: `1px solid ${tokens.bg.cellBorder}`,
                    borderRadius: 4
                  }}
                >
                  <span
                    style={{
                      width: 7,
                      height: 7,
                      borderRadius: '50%',
                      background: STATUS_COLOR[profile.authStatus],
                      flexShrink: 0
                    }}
                    title={STATUS_LABEL[profile.authStatus]}
                  />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: tokens.font.sizeSmall }}>
                      {profile.label}
                      {profile.isDefault && (
                        <span style={{ marginLeft: 6, fontSize: 9, color: tokens.accent }}>
                          DEFAULT
                        </span>
                      )}
                    </div>
                    <div
                      style={{
                        fontSize: 10,
                        color: tokens.fg.placeholder,
                        fontFamily: tokens.font.mono,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap'
                      }}
                    >
                      {profile.apiKeyEnv ? `$${profile.apiKeyEnv}` : profile.resolvedDir}
                      {' · '}
                      {/* The real identity beats a self-chosen label for knowing
                          which account a session will act and bill as. */}
                      {profile.identity ?? STATUS_LABEL[profile.authStatus]}
                    </div>
                  </div>
                  <button
                    onClick={() => signIn(profile)}
                    style={smallButton()}
                    title={
                      kind === 'claude'
                        ? 'Opens a session under this account — type /login there'
                        : `Runs ${kind} login under this account`
                    }
                  >
                    Sign in
                  </button>
                  {!profile.isDefault && (
                    <button
                      onClick={async () => {
                        await window.electronAPI.setDefaultAgentProfile(kind, profile.id)
                        refresh()
                      }}
                      style={smallButton()}
                    >
                      Make default
                    </button>
                  )}
                  {kindProfiles.length > 1 && (
                    <button
                      onClick={async () => {
                        await window.electronAPI.removeAgentProfile(profile.id)
                        refresh()
                        setNotice(
                          'Account removed from the list. Its config directory was left on disk, so the login still exists.'
                        )
                      }}
                      style={smallButton('#e57373')}
                      title="Removes it from the list; the config directory and login are kept"
                    >
                      Remove
                    </button>
                  )}
                </div>
              ))}

              {addingKind === kind ? (
                <div style={{ display: 'flex', gap: 4, marginTop: 4 }}>
                  <input
                    autoFocus
                    value={newLabel}
                    onChange={(e) => setNewLabel(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void submitAdd()
                      if (e.key === 'Escape') setAddingKind(null)
                    }}
                    placeholder="Account name (e.g. Work)"
                    style={inputStyle()}
                  />
                  {entry?.apiKeyEnv && (
                    <input
                      value={apiKeyEnv}
                      onChange={(e) => setApiKeyEnv(e.target.value)}
                      placeholder={`API key env var (${entry.apiKeyEnv})`}
                      title="Only the variable name is stored. Its value is read from the environment at launch."
                      style={inputStyle()}
                    />
                  )}
                  <button onClick={submitAdd} style={smallButton(tokens.accent)}>
                    Add
                  </button>
                  <button onClick={() => setAddingKind(null)} style={smallButton()}>
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  onClick={() => {
                    setAddingKind(kind)
                    setNewLabel('')
                    setApiKeyEnv('')
                  }}
                  data-testid={`add-profile-${kind}`}
                  style={{ ...smallButton(), marginTop: 4 }}
                >
                  + Add {AGENT_LABELS[kind]} account
                </button>
              )}
            </section>
          )
        })}
      </div>
    </div>
  )
}

function smallButton(color: string = tokens.fg.secondary): React.CSSProperties {
  return {
    padding: '3px 7px',
    background: 'rgba(255,255,255,0.08)',
    border: 'none',
    borderRadius: 3,
    color,
    fontSize: 10,
    fontFamily: tokens.font.ui,
    cursor: 'pointer',
    flexShrink: 0
  }
}

function inputStyle(): React.CSSProperties {
  return {
    flex: 1,
    minWidth: 0,
    padding: '3px 6px',
    background: tokens.bg.input,
    border: `1px solid ${tokens.bg.inputBorder}`,
    borderRadius: 3,
    color: tokens.fg.primary,
    fontSize: 11,
    fontFamily: tokens.font.ui
  }
}
