import { useState, useEffect, useRef } from 'react'
import { useAppDispatch } from '../../stores/app-state'
import { tokens } from '../../lib/design-tokens'
import type { Session } from '../../../../shared/types'
import { AGENT_LABELS } from '../../../../shared/agents'
import { AgentBadge } from './AgentBadge'

interface SessionItemProps {
  session: Session
  inGrid: boolean
  isActive: boolean
  /** Account label, shown only when the agent has more than one account. */
  profileLabel?: string | null
  onClick: () => void
}

export function SessionItem({
  session,
  inGrid,
  isActive,
  profileLabel,
  onClick
}: SessionItemProps) {
  const dispatch = useAppDispatch()
  const [renaming, setRenaming] = useState(false)
  const [renameValue, setRenameValue] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  const displayName = session.name || 'Unnamed Session'
  const cwdBasename = session.cwd.split('/').pop() || session.cwd
  const isLockedByOther = session.lockedBy !== null
  // Only show "Not resumable" for sessions that actually ran but we couldn't capture the conversation ID.
  // Sessions that never ran (no output preview) don't need the warning — there's nothing to resume.
  const isNotResumable =
    session.agentSessionId === null && session.status === 'idle' && !!session.lastOutputPreview
  const forkedFrom = session.originAgentKind

  useEffect(() => {
    const cleanup = window.electronAPI.onStartRename((sessionId: string) => {
      if (sessionId === session.id) {
        setRenaming(true)
        setRenameValue(session.name || '')
      }
    })
    return cleanup
  }, [session.id, session.name])

  useEffect(() => {
    if (renaming && inputRef.current) {
      inputRef.current.focus()
      inputRef.current.select()
    }
  }, [renaming])

  const confirmRename = () => {
    const trimmed = renameValue.trim()
    if (trimmed && trimmed !== session.name) {
      dispatch({ type: 'UPDATE_SESSION', id: session.id, fields: { name: trimmed } })
      window.electronAPI.updateSession(session.id, { name: trimmed })
    }
    setRenaming(false)
  }

  const cancelRename = () => {
    setRenaming(false)
  }

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault()
    window.electronAPI.showSessionContextMenu(session.id)
  }

  const handleDoubleClick = (e: React.MouseEvent) => {
    e.stopPropagation()
    setRenaming(true)
    setRenameValue(session.name || '')
  }

  return (
    <div
      onClick={onClick}
      onContextMenu={handleContextMenu}
      data-testid={`session-item-${session.id}`}
      style={{
        padding: '8px 12px',
        cursor: isLockedByOther ? 'not-allowed' : 'pointer',
        display: 'flex',
        flexDirection: 'column',
        gap: 2,
        borderBottom: `1px solid ${tokens.bg.cellBorder}`,
        borderLeft: isActive ? `2px solid ${tokens.accent}` : '2px solid transparent',
        background: isActive ? `${tokens.accent}11` : 'transparent',
        opacity: isLockedByOther ? 0.5 : 1,
        transition: 'background 0.15s ease, border-left-color 0.15s ease'
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        {/* Open/closed dot — green if open in grid, dim if not */}
        <div
          data-testid={`status-dot-${session.id}`}
          style={{
            width: 8,
            height: 8,
            borderRadius: '50%',
            background: inGrid ? tokens.status.running : tokens.status.idle,
            flexShrink: 0
          }}
        />

        {/* Name (inline rename on double-click) */}
        {renaming ? (
          <input
            ref={inputRef}
            value={renameValue}
            onChange={(e) => setRenameValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') confirmRename()
              if (e.key === 'Escape') cancelRename()
            }}
            onBlur={confirmRename}
            onClick={(e) => e.stopPropagation()}
            style={{
              flex: 1,
              background: tokens.bg.input,
              border: `1px solid ${tokens.bg.inputBorder}`,
              borderRadius: 2,
              color: tokens.fg.primary,
              fontSize: tokens.font.sizeSmall,
              fontFamily: tokens.font.ui,
              padding: '1px 4px',
              outline: 'none'
            }}
          />
        ) : (
          <span
            onDoubleClick={handleDoubleClick}
            style={{
              flex: 1,
              color: tokens.fg.primary,
              fontSize: tokens.font.sizeSmall,
              fontFamily: tokens.font.ui,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap'
            }}
          >
            {displayName}
          </span>
        )}
      </div>

      {/* Agent + account, and where a forked session came from */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 4,
          paddingLeft: 14,
          overflow: 'hidden'
        }}
      >
        <AgentBadge
          agentKind={session.agentKind}
          profileLabel={profileLabel}
          model={session.model}
        />
        {forkedFrom && (
          <span
            data-testid={`forked-from-${session.id}`}
            title={`Continued from a ${AGENT_LABELS[forkedFrom]} session`}
            style={{
              color: tokens.fg.placeholder,
              fontSize: 9,
              fontFamily: tokens.font.ui,
              flexShrink: 0
            }}
          >
            {`↪ from ${AGENT_LABELS[forkedFrom]}`}
          </span>
        )}
      </div>

      {/* Directory basename */}
      <div
        data-testid={`cwd-${session.id}`}
        style={{
          color: tokens.fg.secondary,
          fontSize: '11px',
          fontFamily: tokens.font.ui,
          paddingLeft: 14,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap'
        }}
      >
        {cwdBasename}
      </div>

      {/* Last output preview */}
      {session.lastOutputPreview && (
        <div
          style={{
            color: tokens.fg.placeholder,
            fontSize: '11px',
            fontFamily: tokens.font.mono,
            paddingLeft: 14,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap'
          }}
        >
          {session.lastOutputPreview}
        </div>
      )}

      {/* Warning: not resumable */}
      {isNotResumable && (
        <div
          data-testid={`warning-${session.id}`}
          style={{
            color: tokens.status.waiting,
            fontSize: '10px',
            fontFamily: tokens.font.ui,
            paddingLeft: 14
          }}
        >
          Not resumable
        </div>
      )}
    </div>
  )
}
