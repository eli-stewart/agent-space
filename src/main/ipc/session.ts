import { ipcMain } from 'electron'
import { randomUUID } from 'node:crypto'
import type { SessionStore } from '../services/session-store'
import type { PtyManager } from '../services/pty-manager'
import type { AgentProfileStore } from '../services/agent-profiles'
import type { SessionLauncher } from '../services/session-launcher'
import type { ForkSessionPayload, SearchPayload } from '../../shared/types'
import type { AgentKind } from '../../shared/agents'
import { isAgentKind } from '../../shared/agents'
import { findRecoveryCandidates } from '../services/transcript-recovery'
import { log } from '../services/logger'

export function registerSessionIpc(
  sessionStore: SessionStore,
  ptyManager: PtyManager,
  profiles: AgentProfileStore,
  launcher: SessionLauncher
): void {
  ipcMain.handle(
    'session:create',
    async (
      _event,
      cwd: string,
      remoteHost?: string | null,
      options?: {
        agentKind?: AgentKind
        profileId?: string | null
        model?: string | null
        dangerousMode?: boolean
      }
    ) => {
      const agentKind = isAgentKind(options?.agentKind) ? options.agentKind : 'claude'
      const profile = profiles.resolve(agentKind, options?.profileId)
      log.info('IPC session:create', { cwd, remoteHost: remoteHost ?? null, agentKind })
      return sessionStore.create({
        id: randomUUID(),
        cwd,
        remoteHost: remoteHost ?? null,
        agentKind,
        profileId: profile.id,
        model: options?.model ?? null,
        dangerousMode: options?.dangerousMode ?? false
      })
    }
  )

  ipcMain.handle('session:list', async () => {
    return sessionStore.getAll()
  })

  ipcMain.handle('session:get', async (_event, id: string) => {
    log.info('IPC session:get', { id })
    return sessionStore.getById(id)
  })

  ipcMain.handle('session:update', async (_event, id: string, fields: Record<string, unknown>) => {
    log.info('IPC session:update', { id, fields: Object.keys(fields) })
    sessionStore.update(id, fields)
  })

  ipcMain.handle('session:delete', async (_event, id: string) => {
    log.info('IPC session:delete', { id })
    ptyManager.kill(id)
    sessionStore.unlock(id)
    sessionStore.delete(id)
  })

  ipcMain.handle('session:search', async (_event, payload: SearchPayload) => {
    return sessionStore.search(payload)
  })

  /**
   * Fork a session onto another agent, carrying a handoff brief across. Returns
   * the new session row plus the brief path; the renderer opens it and passes
   * `injectPrompt` so the receiving agent is primed once its TUI is ready.
   */
  ipcMain.handle('session:fork', async (_event, payload: ForkSessionPayload) => {
    log.info('IPC session:fork', payload)
    if (!isAgentKind(payload.agentKind)) return { error: 'Unknown agent kind' }
    const result = launcher.fork({
      sourceSessionId: payload.sourceSessionId,
      agentKind: payload.agentKind,
      profileId: payload.profileId,
      model: payload.model,
      dangerousMode: payload.dangerousMode
    })
    if ('error' in result) return result
    return {
      session: result.session,
      handoffPath: result.handoffPath,
      warning: result.warning,
      injectPrompt: launcher.handoffPromptFor(result.session)
    }
  })

  // Recovery: list transcripts in this session's agent+profile store so a session
  // whose conversation id was lost can be relinked to its history.
  ipcMain.handle('session:recoverCandidates', async (_event, id: string) => {
    const session = sessionStore.getById(id)
    if (!session) return []
    // Scope to the same agent so a Codex id can't be offered for a Claude row.
    const used = sessionStore.getUsedAgentSessionIds(session.agentKind)
    if (session.agentSessionId) used.delete(session.agentSessionId)
    const profile = profiles.resolve(session.agentKind, session.profileId)
    log.info('IPC session:recoverCandidates', {
      id,
      cwd: session.cwd,
      agentKind: session.agentKind,
      profileId: profile.id
    })
    return findRecoveryCandidates(session.agentKind, profile, session.cwd, used)
  })

  // Link a chosen transcript to a session, restoring resumable history.
  ipcMain.handle('session:linkTranscript', async (_event, id: string, agentSessionId: string) => {
    log.info('IPC session:linkTranscript', { id, agentSessionId })
    sessionStore.update(id, { agentSessionId })
  })

  ipcMain.handle('session:statuses', async () => {
    const sessions = sessionStore.getAll()
    const statuses: Record<
      string,
      { lastOutputTime: number | null; isAlive: boolean; awaitingInput: boolean }
    > = {}
    for (const s of sessions) {
      statuses[s.id] = {
        lastOutputTime: ptyManager.getLastOutputTime(s.id),
        isAlive: ptyManager.isAlive(s.id),
        // Surfaces "this session is asking you something" — a login that expired,
        // a first-run trust prompt — which is the only reliable re-auth signal.
        awaitingInput: ptyManager.isAwaitingInput(s.id)
      }
    }
    return statuses
  })
}
