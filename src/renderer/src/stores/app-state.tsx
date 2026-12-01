import { createContext, useContext, useReducer, type Dispatch } from 'react'
import type {
  Session,
  SessionStatus,
  CommanderMode,
  CommanderNotification
} from '../../../shared/types'
import { pushToGrid, removeFromGrid } from '../../../shared/grid-queue'

export interface AppState {
  sessions: Session[]
  gridQueue: string[] // Ordered session IDs in grid
  exitedSessions: Set<string> // Track sessions that have exited
  terminalGeneration: Map<string, number> // Incremented on PTY restart to force fresh xterm
  zoomedSessionId: string | null
  activeSessionId: string | null // Currently focused/active session
  sidebarCollapsed: boolean
  searchQuery: string
  commanderMode: CommanderMode
  commanderRemaining: number
  deepProblem: string
  pendingNotifications: CommanderNotification[]
  focusSessionId: string | null
}

export type AppAction =
  | { type: 'SET_SESSIONS'; sessions: Session[] } // Initial load only
  | { type: 'ADD_SESSION'; session: Session }
  | { type: 'UPDATE_SESSION'; id: string; fields: Partial<Session> }
  | { type: 'REMOVE_SESSION'; id: string }
  | { type: 'UPDATE_STATUSES'; statuses: Record<string, SessionStatus> }
  | { type: 'ADD_TO_GRID'; sessionId: string }
  | { type: 'REMOVE_FROM_GRID'; sessionId: string }
  | { type: 'MARK_EXITED'; sessionId: string }
  | { type: 'ZOOM'; sessionId: string }
  | { type: 'UNZOOM' }
  | { type: 'SET_ACTIVE_SESSION'; sessionId: string | null }
  | { type: 'SET_SEARCH'; query: string }
  | { type: 'TOGGLE_SIDEBAR' }
  | { type: 'BUMP_TERMINAL_GENERATION'; sessionId: string }
  | { type: 'SET_COMMANDER_MODE'; mode: CommanderMode }
  | { type: 'COMMANDER_TICK'; remaining: number }
  | { type: 'SET_DEEP_PROBLEM'; text: string }
  | { type: 'ENQUEUE_NOTIFICATION'; notification: CommanderNotification }
  | { type: 'CLEAR_NOTIFICATIONS' }
  | { type: 'SET_FOCUS_SESSION'; sessionId: string | null }

export const initialState: AppState = {
  sessions: [],
  gridQueue: [],
  exitedSessions: new Set(),
  terminalGeneration: new Map(),
  zoomedSessionId: null,
  activeSessionId: null,
  sidebarCollapsed: false,
  searchQuery: '',
  commanderMode: 'off' as CommanderMode,
  commanderRemaining: 0,
  deepProblem: '',
  pendingNotifications: [],
  focusSessionId: null
}

export function appReducer(state: AppState, action: AppAction): AppState {
  switch (action.type) {
    case 'SET_SESSIONS':
      return { ...state, sessions: action.sessions }

    case 'ADD_SESSION':
      return {
        ...state,
        sessions: [action.session, ...state.sessions]
      }

    case 'UPDATE_SESSION':
      return {
        ...state,
        sessions: state.sessions.map((s) => (s.id === action.id ? { ...s, ...action.fields } : s))
      }

    case 'REMOVE_SESSION': {
      const newQueue = removeFromGrid(state.gridQueue, action.id)
      const newExited = new Set(state.exitedSessions)
      newExited.delete(action.id)
      return {
        ...state,
        sessions: state.sessions.filter((s) => s.id !== action.id),
        gridQueue: newQueue,
        exitedSessions: newExited,
        zoomedSessionId: state.zoomedSessionId === action.id ? null : state.zoomedSessionId,
        activeSessionId: state.activeSessionId === action.id ? null : state.activeSessionId
      }
    }

    case 'UPDATE_STATUSES': {
      // Status-only merge — never clobbers names, previews, or optimistic updates
      return {
        ...state,
        sessions: state.sessions.map((s) => {
          const newStatus = action.statuses[s.id]
          if (newStatus !== undefined && newStatus !== s.status) {
            return { ...s, status: newStatus }
          }
          return s
        })
      }
    }

    case 'ADD_TO_GRID': {
      // Don't add if already in grid
      if (state.gridQueue.includes(action.sessionId)) return state
      const { queue } = pushToGrid(state.gridQueue, action.sessionId)
      return { ...state, gridQueue: queue }
    }

    case 'REMOVE_FROM_GRID': {
      const newQueue = removeFromGrid(state.gridQueue, action.sessionId)
      const newExited = new Set(state.exitedSessions)
      newExited.delete(action.sessionId)
      return {
        ...state,
        gridQueue: newQueue,
        exitedSessions: newExited,
        zoomedSessionId: state.zoomedSessionId === action.sessionId ? null : state.zoomedSessionId,
        activeSessionId: state.activeSessionId === action.sessionId ? null : state.activeSessionId
      }
    }

    case 'MARK_EXITED': {
      const newExited = new Set(state.exitedSessions)
      newExited.add(action.sessionId)
      return { ...state, exitedSessions: newExited }
    }

    case 'ZOOM':
      return { ...state, zoomedSessionId: action.sessionId }

    case 'UNZOOM':
      return { ...state, zoomedSessionId: null }

    case 'SET_ACTIVE_SESSION':
      return { ...state, activeSessionId: action.sessionId }

    case 'SET_SEARCH':
      return { ...state, searchQuery: action.query }

    case 'TOGGLE_SIDEBAR':
      return { ...state, sidebarCollapsed: !state.sidebarCollapsed }

    case 'BUMP_TERMINAL_GENERATION': {
      const newGen = new Map(state.terminalGeneration)
      newGen.set(action.sessionId, (newGen.get(action.sessionId) || 0) + 1)
      const newExited = new Set(state.exitedSessions)
      newExited.delete(action.sessionId)
      return { ...state, terminalGeneration: newGen, exitedSessions: newExited }
    }

    case 'SET_COMMANDER_MODE': {
      if (action.mode === 'off') {
        return {
          ...state,
          commanderMode: 'off',
          commanderRemaining: 0,
          pendingNotifications: [],
          focusSessionId: null
        }
      }
      return { ...state, commanderMode: action.mode }
    }

    case 'COMMANDER_TICK':
      return { ...state, commanderRemaining: action.remaining }

    case 'SET_DEEP_PROBLEM':
      return { ...state, deepProblem: action.text }

    case 'ENQUEUE_NOTIFICATION': {
      const notifications = [...state.pendingNotifications, action.notification]
      // Cap at 50 notifications
      if (notifications.length > 50) notifications.shift()
      return { ...state, pendingNotifications: notifications }
    }

    case 'CLEAR_NOTIFICATIONS':
      return { ...state, pendingNotifications: [] }

    case 'SET_FOCUS_SESSION':
      return { ...state, focusSessionId: action.sessionId }

    default:
      return state
  }
}

// Context
const AppStateContext = createContext<AppState>(initialState)
const AppDispatchContext = createContext<Dispatch<AppAction>>(() => {})

export function useAppState() {
  return useContext(AppStateContext)
}
export function useAppDispatch() {
  return useContext(AppDispatchContext)
}

function loggingReducer(state: AppState, action: AppAction): AppState {
  switch (action.type) {
    case 'SET_SESSIONS':
      console.log(`[state] SET_SESSIONS count=${action.sessions.length}`)
      break
    case 'ADD_SESSION':
      console.log(`[state] ADD_SESSION id=${action.session.id}`)
      break
    case 'UPDATE_SESSION':
      console.log(
        `[state] UPDATE_SESSION id=${action.id} fields=${Object.keys(action.fields).join(',')}`
      )
      break
    case 'REMOVE_SESSION':
      console.log(`[state] REMOVE_SESSION id=${action.id}`)
      break
    case 'UPDATE_STATUSES':
      // Too frequent to log individual statuses
      break
    case 'ADD_TO_GRID':
      console.log(`[state] ADD_TO_GRID sessionId=${action.sessionId}`)
      break
    case 'REMOVE_FROM_GRID':
      console.log(`[state] REMOVE_FROM_GRID sessionId=${action.sessionId}`)
      break
    case 'MARK_EXITED':
      console.log(`[state] MARK_EXITED sessionId=${action.sessionId}`)
      break
    case 'ZOOM':
      console.log(`[state] ZOOM sessionId=${action.sessionId}`)
      break
    case 'UNZOOM':
      console.log('[state] UNZOOM')
      break
    case 'SET_ACTIVE_SESSION':
      console.log(`[state] SET_ACTIVE_SESSION sessionId=${action.sessionId}`)
      break
    case 'SET_SEARCH':
      console.log(`[state] SET_SEARCH query="${action.query}"`)
      break
    case 'TOGGLE_SIDEBAR':
      console.log('[state] TOGGLE_SIDEBAR')
      break
    case 'BUMP_TERMINAL_GENERATION':
      console.log(`[state] BUMP_TERMINAL_GENERATION sessionId=${action.sessionId}`)
      break
    case 'SET_COMMANDER_MODE':
      console.log(`[state] SET_COMMANDER_MODE mode=${action.mode}`)
      break
    case 'COMMANDER_TICK':
      // Too frequent to log
      break
    case 'SET_DEEP_PROBLEM':
      console.log(`[state] SET_DEEP_PROBLEM length=${action.text.length}`)
      break
    case 'ENQUEUE_NOTIFICATION':
      console.log(
        `[state] ENQUEUE_NOTIFICATION sessionId=${action.notification.sessionId} type=${action.notification.type}`
      )
      break
    case 'CLEAR_NOTIFICATIONS':
      console.log('[state] CLEAR_NOTIFICATIONS')
      break
    case 'SET_FOCUS_SESSION':
      console.log(`[state] SET_FOCUS_SESSION sessionId=${action.sessionId}`)
      break
  }
  return appReducer(state, action)
}

// Provider component
export function AppStateProvider({ children }: { children: React.ReactNode }) {
  const [state, dispatch] = useReducer(loggingReducer, initialState)
  return (
    <AppStateContext.Provider value={state}>
      <AppDispatchContext.Provider value={dispatch}>{children}</AppDispatchContext.Provider>
    </AppStateContext.Provider>
  )
}
