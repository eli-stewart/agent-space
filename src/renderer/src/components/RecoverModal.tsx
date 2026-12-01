import { useEffect, useState } from 'react'
import { tokens } from '../lib/design-tokens'

interface Candidate {
  claudeSessionId: string
  mtimeMs: number
  sizeBytes: number
  preview: string
  linkedToOther: boolean
}

interface RecoverModalProps {
  // Called when the user picks a transcript to relink to the session.
  onLink: (sessionId: string, claudeSessionId: string) => void
}

function humanSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function relativeTime(ms: number): string {
  const diff = Date.now() - ms
  const mins = Math.round(diff / 60000)
  if (mins < 60) return `${mins}m ago`
  const hrs = Math.round(mins / 60)
  if (hrs < 24) return `${hrs}h ago`
  return `${Math.round(hrs / 24)}d ago`
}

export function RecoverModal({ onLink }: RecoverModalProps) {
  const [sessionId, setSessionId] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [candidates, setCandidates] = useState<Candidate[]>([])

  useEffect(() => {
    return window.electronAPI.onStartRecover(async (id: string) => {
      setSessionId(id)
      setLoading(true)
      setCandidates([])
      const result = await window.electronAPI.recoverCandidates(id)
      setCandidates(result)
      setLoading(false)
    })
  }, [])

  if (!sessionId) return null

  const close = () => {
    setSessionId(null)
    setCandidates([])
  }

  const pick = (claudeSessionId: string) => {
    onLink(sessionId, claudeSessionId)
    close()
  }

  return (
    <div
      onClick={close}
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0,0,0,0.55)',
        zIndex: 1000,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center'
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 620,
          maxHeight: '78vh',
          background: tokens.bg.sidebar,
          border: `1px solid ${tokens.bg.cellBorder}`,
          borderRadius: 8,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          boxShadow: '0 12px 40px rgba(0,0,0,0.5)'
        }}
      >
        <div style={{ padding: '12px 16px', borderBottom: `1px solid ${tokens.bg.cellBorder}` }}>
          <div style={{ fontSize: 14, color: tokens.fg.primary, fontWeight: 600 }}>
            Recover conversation history
          </div>
          <div style={{ fontSize: 11, color: tokens.fg.secondary, marginTop: 3 }}>
            Pick the transcript that belongs to this session. Newest first. Linking restores resume.
          </div>
        </div>
        <div style={{ overflowY: 'auto' }}>
          {loading && (
            <div style={{ padding: 16, fontSize: 12, color: tokens.fg.secondary }}>
              Scanning transcripts…
            </div>
          )}
          {!loading && candidates.length === 0 && (
            <div style={{ padding: 16, fontSize: 12, color: tokens.fg.secondary }}>
              No transcripts found for this session&apos;s directory.
            </div>
          )}
          {!loading &&
            candidates.map((c) => (
              <button
                key={c.claudeSessionId}
                onClick={() => pick(c.claudeSessionId)}
                title={
                  c.linkedToOther
                    ? 'Already linked to another session — linking here will share it'
                    : c.claudeSessionId
                }
                style={{
                  display: 'block',
                  width: '100%',
                  textAlign: 'left',
                  padding: '9px 16px',
                  background: 'transparent',
                  border: 'none',
                  borderBottom: `1px solid ${tokens.bg.cellBorder}`,
                  cursor: 'pointer',
                  opacity: c.linkedToOther ? 0.55 : 1
                }}
                onMouseEnter={(e) => (e.currentTarget.style.background = 'rgba(255,255,255,0.05)')}
                onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
              >
                <div
                  style={{
                    fontSize: 12,
                    color: tokens.fg.primary,
                    fontFamily: tokens.font.ui,
                    marginBottom: 3
                  }}
                >
                  {c.preview}
                </div>
                <div
                  style={{ fontSize: 10, color: tokens.fg.secondary, fontFamily: tokens.font.mono }}
                >
                  {humanSize(c.sizeBytes)} · {relativeTime(c.mtimeMs)} ·{' '}
                  {c.claudeSessionId.slice(0, 8)}
                  {c.linkedToOther ? ' · already linked' : ''}
                </div>
              </button>
            ))}
        </div>
        <div
          style={{
            padding: '8px 16px',
            borderTop: `1px solid ${tokens.bg.cellBorder}`,
            textAlign: 'right'
          }}
        >
          <button
            onClick={close}
            style={{
              padding: '5px 12px',
              background: 'rgba(255,255,255,0.08)',
              border: 'none',
              borderRadius: 4,
              color: tokens.fg.secondary,
              fontSize: 12,
              cursor: 'pointer'
            }}
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  )
}
