import { useState } from 'react'
import { Terminal } from '../terminal/Terminal'
import { tokens } from '../../lib/design-tokens'
import { AgentBadge } from '../sidebar/AgentBadge'
import type { AgentKind } from '../../../../shared/agents'

interface TerminalCellProps {
  sessionId: string
  cellName: string
  label?: string
  exited?: boolean
  zoomed?: boolean
  isActive?: boolean
  dangerousMode?: boolean
  commanderMode?: string
  isFocusSession?: boolean
  agentKind?: AgentKind
  profileLabel?: string | null
  model?: string | null
  onClose: (sessionId: string) => void
  onZoom: (sessionId: string) => void
  onFocus: (sessionId: string) => void
  onToggleDangerous: (sessionId: string) => void
  onToggleFocus?: (sessionId: string) => void
}

export function TerminalCell({
  sessionId,
  cellName,
  label,
  exited,
  zoomed,
  isActive,
  dangerousMode,
  commanderMode,
  isFocusSession,
  agentKind,
  profileLabel,
  model,
  onClose,
  onZoom,
  onFocus,
  onToggleDangerous,
  onToggleFocus
}: TerminalCellProps) {
  const [hovered, setHovered] = useState(false)

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        width: '100%',
        height: '100%',
        background: tokens.bg.cell,
        border: isActive ? `1px solid ${tokens.accent}` : '1px solid transparent',
        boxShadow: isActive ? `0 0 8px ${tokens.accent}33` : 'none',
        boxSizing: 'border-box',
        transition: 'border-color 0.15s ease, box-shadow 0.15s ease'
      }}
      onMouseDown={() => onFocus(sessionId)}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      data-testid={`terminal-cell-${cellName}`}
    >
      {/* Header bar with label and controls */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          height: 24,
          flexShrink: 0,
          padding: '0 8px',
          background: 'rgba(0,0,0,0.3)',
          borderBottom: `1px solid ${tokens.bg.cellBorder}`
        }}
      >
        {/* Which agent + account owns this cell. With two Claude logins open at
            once, this is the only on-screen distinction between them. */}
        {agentKind && (
          <span style={{ marginRight: 6, flexShrink: 0 }}>
            <AgentBadge agentKind={agentKind} profileLabel={profileLabel} model={model} />
          </span>
        )}

        <span
          style={{
            flex: 1,
            color: tokens.fg.secondary,
            fontSize: 11,
            fontFamily: tokens.font.ui,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap'
          }}
        >
          {label}
        </span>

        {/* Focus pin toggle - only visible in deep mode */}
        {commanderMode === 'deep' && (
          <button
            onClick={(e) => {
              e.stopPropagation()
              onToggleFocus?.(sessionId)
            }}
            style={{
              width: 20,
              height: 16,
              borderRadius: 3,
              border: 'none',
              background: isFocusSession ? '#1565c0' : 'rgba(255,255,255,0.08)',
              color: isFocusSession ? '#fff' : tokens.fg.secondary,
              cursor: 'pointer',
              fontSize: 10,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              lineHeight: 1,
              marginRight: 4,
              flexShrink: 0,
              transition: 'background 0.15s ease'
            }}
            title={
              isFocusSession ? 'Focused session - click to unfocus' : 'Click to focus this session'
            }
            aria-label="Toggle focus session"
          >
            {isFocusSession ? '\u25C9' : '\u25CE'}
          </button>
        )}

        {/* Dangerous mode toggle - always visible */}
        <button
          onClick={(e) => {
            e.stopPropagation()
            onToggleDangerous(sessionId)
          }}
          style={{
            width: 20,
            height: 16,
            borderRadius: 3,
            border: 'none',
            background: dangerousMode ? '#d32f2f' : 'rgba(255,255,255,0.08)',
            color: dangerousMode ? '#fff' : tokens.fg.secondary,
            cursor: 'pointer',
            fontSize: 10,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            lineHeight: 1,
            marginRight: 4,
            flexShrink: 0,
            transition: 'background 0.15s ease'
          }}
          title={
            dangerousMode
              ? 'Dangerous mode ON - click to disable'
              : 'Click to enable dangerous mode'
          }
          aria-label="Toggle dangerous mode"
        >
          {'\u26A1'}
        </button>

        {/* Exited badge */}
        {exited && (
          <span
            style={{
              color: tokens.status.idle,
              fontSize: 10,
              fontFamily: tokens.font.ui,
              marginRight: 8
            }}
          >
            Exited
          </span>
        )}

        {/* Controls - visible on hover */}
        {hovered && (
          <div style={{ display: 'flex', gap: 4 }}>
            <button
              onClick={(e) => {
                e.stopPropagation()
                onZoom(sessionId)
              }}
              style={{
                width: 18,
                height: 18,
                borderRadius: 3,
                border: 'none',
                background: 'rgba(255,255,255,0.1)',
                color: tokens.fg.secondary,
                cursor: 'pointer',
                fontSize: 10,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                lineHeight: 1
              }}
              aria-label="Zoom terminal"
            >
              {zoomed ? '\u25a3' : '\u25a1'}
            </button>
            <button
              onClick={(e) => {
                e.stopPropagation()
                onClose(sessionId)
              }}
              style={{
                width: 18,
                height: 18,
                borderRadius: 3,
                border: 'none',
                background: 'rgba(255,255,255,0.1)',
                color: tokens.fg.secondary,
                cursor: 'pointer',
                fontSize: 10,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                lineHeight: 1
              }}
              aria-label="Close terminal"
            >
              {'\u2715'}
            </button>
          </div>
        )}
      </div>

      {/* Terminal */}
      <div
        data-testid={`terminal-area-${cellName}`}
        style={{ flex: 1, overflow: 'hidden' }}
        onDoubleClick={() => onZoom(sessionId)}
      >
        <Terminal sessionId={sessionId} active={!exited} />
      </div>
    </div>
  )
}
