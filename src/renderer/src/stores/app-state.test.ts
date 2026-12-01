import { describe, it, expect } from 'vitest'
import { appReducer, initialState, type AppState } from './app-state'
import { makeSession } from '../../../shared/session-fixture'

describe('appReducer', () => {
  it('SET_SESSIONS replaces session list', () => {
    const sessions = [makeSession({ id: 's1' }), makeSession({ id: 's2' })]
    const state = appReducer(initialState, { type: 'SET_SESSIONS', sessions })
    expect(state.sessions).toEqual(sessions)
    expect(state.sessions.length).toBe(2)
  })

  it('ADD_SESSION prepends to sessions', () => {
    const existing = makeSession({ id: 's1' })
    const newSession = makeSession({ id: 's2' })
    const stateWithOne: AppState = { ...initialState, sessions: [existing] }
    const state = appReducer(stateWithOne, { type: 'ADD_SESSION', session: newSession })
    expect(state.sessions.length).toBe(2)
    expect(state.sessions[0].id).toBe('s2')
    expect(state.sessions[1].id).toBe('s1')
  })

  it('UPDATE_SESSION modifies fields of matching session', () => {
    const session = makeSession({ id: 's1', name: 'Old Name' })
    const stateWithSession: AppState = { ...initialState, sessions: [session] }
    const state = appReducer(stateWithSession, {
      type: 'UPDATE_SESSION',
      id: 's1',
      fields: { name: 'New Name' }
    })
    expect(state.sessions[0].name).toBe('New Name')
    // Other fields unchanged
    expect(state.sessions[0].cwd).toBe('/home/user/project')
  })

  it('UPDATE_SESSION no-ops for non-existent id', () => {
    const session = makeSession({ id: 's1', name: 'Original' })
    const stateWithSession: AppState = { ...initialState, sessions: [session] }
    const state = appReducer(stateWithSession, {
      type: 'UPDATE_SESSION',
      id: 'non-existent',
      fields: { name: 'Changed' }
    })
    expect(state.sessions[0].name).toBe('Original')
  })

  it('REMOVE_SESSION removes from sessions and gridQueue', () => {
    const session = makeSession({ id: 's1' })
    const stateWithSession: AppState = {
      ...initialState,
      sessions: [session],
      gridQueue: ['s1']
    }
    const state = appReducer(stateWithSession, { type: 'REMOVE_SESSION', id: 's1' })
    expect(state.sessions.length).toBe(0)
    expect(state.gridQueue.length).toBe(0)
  })

  it('REMOVE_SESSION unzooms if zoomed session removed', () => {
    const session = makeSession({ id: 's1' })
    const stateWithZoom: AppState = {
      ...initialState,
      sessions: [session],
      gridQueue: ['s1'],
      zoomedSessionId: 's1'
    }
    const state = appReducer(stateWithZoom, { type: 'REMOVE_SESSION', id: 's1' })
    expect(state.zoomedSessionId).toBeNull()
  })

  it('UPDATE_STATUSES only updates status field, not name', () => {
    const session = makeSession({ id: 's1', name: 'My Session', status: 'idle' })
    const stateWithSession: AppState = { ...initialState, sessions: [session] }
    const state = appReducer(stateWithSession, {
      type: 'UPDATE_STATUSES',
      statuses: { s1: 'running' }
    })
    expect(state.sessions[0].status).toBe('running')
    expect(state.sessions[0].name).toBe('My Session')
  })

  it('ADD_TO_GRID calls pushToGrid and updates queue', () => {
    const state = appReducer(initialState, { type: 'ADD_TO_GRID', sessionId: 's1' })
    expect(state.gridQueue).toEqual(['s1'])
  })

  it('ADD_TO_GRID no-ops if already in grid', () => {
    const stateWithGrid: AppState = { ...initialState, gridQueue: ['s1'] }
    const state = appReducer(stateWithGrid, { type: 'ADD_TO_GRID', sessionId: 's1' })
    expect(state).toBe(stateWithGrid) // same reference, no change
  })

  it('ADD_TO_GRID at 10 bumps oldest', () => {
    const fullQueue = Array.from({ length: 10 }, (_, i) => `s${i + 1}`)
    const stateWithFull: AppState = { ...initialState, gridQueue: fullQueue }
    const state = appReducer(stateWithFull, { type: 'ADD_TO_GRID', sessionId: 's11' })
    expect(state.gridQueue.length).toBe(10)
    expect(state.gridQueue).toContain('s11')
    expect(state.gridQueue).not.toContain('s10')
  })

  it('REMOVE_FROM_GRID removes from queue', () => {
    const stateWithGrid: AppState = { ...initialState, gridQueue: ['s1', 's2', 's3'] }
    const state = appReducer(stateWithGrid, { type: 'REMOVE_FROM_GRID', sessionId: 's2' })
    expect(state.gridQueue).toEqual(['s1', 's3'])
  })

  it('REMOVE_FROM_GRID clears exited status for removed session', () => {
    const stateWithExited: AppState = {
      ...initialState,
      gridQueue: ['s1', 's2'],
      exitedSessions: new Set(['s2'])
    }
    const state = appReducer(stateWithExited, { type: 'REMOVE_FROM_GRID', sessionId: 's2' })
    expect(state.exitedSessions.has('s2')).toBe(false)
  })

  it('BUMP_TERMINAL_GENERATION clears exited status, since the session has a fresh PTY', () => {
    const state = appReducer(
      { ...initialState, exitedSessions: new Set(['s1']) },
      { type: 'BUMP_TERMINAL_GENERATION', sessionId: 's1' }
    )
    expect(state.exitedSessions.has('s1')).toBe(false)
    expect(state.terminalGeneration.get('s1')).toBe(1)
  })

  it('MARK_EXITED adds session to exitedSessions', () => {
    const state = appReducer(initialState, { type: 'MARK_EXITED', sessionId: 's1' })
    expect(state.exitedSessions.has('s1')).toBe(true)
  })

  // Zoom is independent of the sidebar; the sidebar is toggled separately.
  it('ZOOM sets zoomedSessionId without touching the sidebar', () => {
    const state = appReducer(initialState, { type: 'ZOOM', sessionId: 's1' })
    expect(state.zoomedSessionId).toBe('s1')
    expect(state.sidebarCollapsed).toBe(initialState.sidebarCollapsed)
  })

  it('UNZOOM clears zoom without touching the sidebar', () => {
    const stateZoomed: AppState = {
      ...initialState,
      zoomedSessionId: 's1',
      sidebarCollapsed: true
    }
    const state = appReducer(stateZoomed, { type: 'UNZOOM' })
    expect(state.zoomedSessionId).toBeNull()
    expect(state.sidebarCollapsed).toBe(true)
  })

  it('SET_SEARCH updates query', () => {
    const state = appReducer(initialState, { type: 'SET_SEARCH', query: 'hello' })
    expect(state.searchQuery).toBe('hello')
  })

  it('TOGGLE_SIDEBAR toggles collapsed state', () => {
    const state1 = appReducer(initialState, { type: 'TOGGLE_SIDEBAR' })
    expect(state1.sidebarCollapsed).toBe(true)
    const state2 = appReducer(state1, { type: 'TOGGLE_SIDEBAR' })
    expect(state2.sidebarCollapsed).toBe(false)
  })
})
