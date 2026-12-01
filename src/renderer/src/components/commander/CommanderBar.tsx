import { useEffect, useRef, useState } from 'react'
import { useAppState, useAppDispatch } from '../../stores/app-state'
import { tokens } from '../../lib/design-tokens'

const STORAGE_KEY = 'commander-deep-problem'

function formatTime(seconds: number): string {
  const m = Math.floor(seconds / 60)
  const s = (seconds % 60).toString().padStart(2, '0')
  return `${m}:${s}`
}

export function CommanderBar() {
  const { commanderMode, commanderRemaining, deepProblem, pendingNotifications } = useAppState()
  const dispatch = useAppDispatch()
  const inputRef = useRef<HTMLInputElement>(null)
  const [localProblem, setLocalProblem] = useState(deepProblem)

  // Load deep problem from localStorage on mount
  useEffect(() => {
    const saved = localStorage.getItem(STORAGE_KEY)
    if (saved) {
      setLocalProblem(saved)
      dispatch({ type: 'SET_DEEP_PROBLEM', text: saved })
    }
  }, [dispatch])

  // Sync local state when store changes externally
  useEffect(() => {
    setLocalProblem(deepProblem)
  }, [deepProblem])

  const saveProblem = () => {
    dispatch({ type: 'SET_DEEP_PROBLEM', text: localProblem })
    localStorage.setItem(STORAGE_KEY, localProblem)
  }

  const handleToggle = async () => {
    const { mode, remaining } = await window.electronAPI.toggleCommander()
    dispatch({ type: 'SET_COMMANDER_MODE', mode })
    dispatch({ type: 'COMMANDER_TICK', remaining })
  }

  const handleStop = async () => {
    const { mode, remaining } = await window.electronAPI.stopCommander()
    dispatch({ type: 'SET_COMMANDER_MODE', mode })
    dispatch({ type: 'COMMANDER_TICK', remaining })
  }

  const isExpired = commanderRemaining === 0 && commanderMode !== 'off'
  const notifCount = pendingNotifications.length

  // Determine bar colors
  let barBg: string = tokens.bg.sidebar
  let barBorder: string = tokens.bg.cellBorder
  if (commanderMode !== 'off') {
    if (isExpired) {
      barBg = tokens.commander.expired
      barBorder = tokens.commander.expiredBorder
    } else if (commanderMode === 'deep') {
      barBg = tokens.commander.deep
      barBorder = tokens.commander.deepBorder
    } else if (commanderMode === 'commander') {
      barBg = tokens.commander.commander
      barBorder = tokens.commander.commanderBorder
    }
  }

  const barStyle: React.CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    height: tokens.commander.barHeight,
    flexShrink: 0,
    padding: '0 16px',
    background: barBg,
    borderBottom: `1px solid ${barBorder}`,
    fontFamily: tokens.font.ui,
    fontSize: tokens.font.sizeBase,
    color: tokens.fg.primary,
    transition: 'background 0.2s, border-color 0.2s'
  }

  const buttonStyle: React.CSSProperties = {
    background: tokens.bg.input,
    border: `1px solid ${tokens.bg.inputBorder}`,
    color: tokens.fg.primary,
    fontFamily: tokens.font.ui,
    fontSize: tokens.font.sizeSmall,
    padding: '4px 12px',
    borderRadius: 4,
    cursor: 'pointer',
    whiteSpace: 'nowrap'
  }

  const inputStyle: React.CSSProperties = {
    flex: 1,
    background: tokens.bg.input,
    border: `1px solid ${tokens.bg.inputBorder}`,
    color: tokens.fg.primary,
    fontFamily: tokens.font.ui,
    fontSize: tokens.font.sizeBase,
    padding: '4px 8px',
    borderRadius: 4,
    outline: 'none',
    minWidth: 0
  }

  const timerStyle: React.CSSProperties = {
    fontFamily: tokens.font.mono,
    fontSize: tokens.font.sizeBase,
    color: isExpired ? tokens.commander.expiredBorder : tokens.fg.secondary,
    whiteSpace: 'nowrap'
  }

  const badgeStyle: React.CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: 20,
    height: 20,
    borderRadius: 10,
    background: tokens.accent,
    color: tokens.bg.app,
    fontSize: tokens.font.sizeSmall,
    fontWeight: 600,
    padding: '0 6px'
  }

  // --- OFF mode ---
  if (commanderMode === 'off') {
    return (
      <div style={barStyle}>
        <span
          style={{
            color: tokens.fg.secondary,
            whiteSpace: 'nowrap',
            fontSize: tokens.font.sizeSmall
          }}
        >
          Deep problem:
        </span>
        <input
          ref={inputRef}
          style={inputStyle}
          value={localProblem}
          onChange={(e) => setLocalProblem(e.target.value)}
          onBlur={saveProblem}
          onKeyDown={(e) => {
            if (e.key === 'Enter') saveProblem()
          }}
          placeholder="What are you working on?"
        />
        <button style={buttonStyle} onClick={handleToggle}>
          Start Deep Work
        </button>
      </div>
    )
  }

  // --- DEEP mode ---
  if (commanderMode === 'deep') {
    return (
      <div style={barStyle}>
        <span style={{ fontSize: '16px', lineHeight: 1 }} title="Deep Work">
          {isExpired ? '\u{1F534}' : '\u{1F7E2}'}
        </span>
        <span
          style={{
            flex: 1,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            fontWeight: 500
          }}
        >
          {deepProblem || 'Deep work session'}
        </span>
        {notifCount > 0 && (
          <span
            style={badgeStyle}
            title={`${notifCount} pending notification${notifCount === 1 ? '' : 's'}`}
          >
            {notifCount}
          </span>
        )}
        <span style={timerStyle}>{isExpired ? "Time's up" : formatTime(commanderRemaining)}</span>
        <button style={buttonStyle} onClick={handleToggle} title="Switch to Commander mode">
          Commander
        </button>
        <button
          style={{ ...buttonStyle, padding: '4px 8px' }}
          onClick={handleStop}
          title="Stop session"
        >
          ✕
        </button>
      </div>
    )
  }

  // --- COMMANDER mode ---
  return (
    <div style={barStyle}>
      <span style={{ fontSize: '16px', lineHeight: 1 }} title="Commander Mode">
        {isExpired ? '\u{1F534}' : '\u{1F7E3}'}
      </span>
      <span
        style={{
          flex: notifCount > 0 ? undefined : 1,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
          fontWeight: 500
        }}
      >
        Commander Mode
      </span>
      {notifCount > 0 && (
        <div
          style={{
            flex: 1,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            overflow: 'hidden'
          }}
        >
          <span style={badgeStyle}>{notifCount}</span>
          <span
            style={{
              color: tokens.fg.secondary,
              fontSize: tokens.font.sizeSmall,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap'
            }}
          >
            {pendingNotifications
              .slice(-3)
              .map((n) => `${n.sessionName || n.sessionId.slice(0, 8)}: ${n.type}`)
              .join(' | ')}
          </span>
        </div>
      )}
      <span style={timerStyle}>{isExpired ? "Time's up" : formatTime(commanderRemaining)}</span>
      <button style={buttonStyle} onClick={handleToggle} title="Switch to Deep mode">
        Deep
      </button>
      <button
        style={{ ...buttonStyle, padding: '4px 8px' }}
        onClick={handleStop}
        title="Stop session"
      >
        ✕
      </button>
    </div>
  )
}
