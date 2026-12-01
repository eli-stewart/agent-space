import { ipcMain } from 'electron'
import { randomUUID } from 'node:crypto'
import os from 'node:os'
import type { AgentProfileStore } from '../services/agent-profiles'
import type { SessionStore } from '../services/session-store'
import type { PtyManager } from '../services/pty-manager'
import type { AgentKind } from '../../shared/agents'
import {
  AGENT_API_KEY_ENV,
  AGENT_AUTH_ISOLATION,
  AGENT_AUTH_MODE,
  AGENT_AUTH_NOTE,
  AGENT_LABELS,
  AGENT_KINDS,
  isAgentKind
} from '../../shared/agents'
import type { AuthIsolation } from '../../shared/agents'
import { getAdapter } from '../services/agents'
import { indexExistingSessions } from '../services/session-indexer'
import { AgentProfileStore as ProfileStoreClass } from '../services/agent-profiles'
import { log } from '../services/logger'

export interface AgentCatalogEntry {
  kind: AgentKind
  displayName: string
  installed: boolean
  binaryPath: string | null
  installHint: string
  defaultModels: string[]
  authMode: 'config-dir' | 'api-key'
  /** How completely a profile separates credentials for this agent. */
  authIsolation: AuthIsolation
  /** Caveat to show when isolation is not complete. */
  authNote: string | null
  /** Env var that overrides the stored login, when the agent supports one. */
  apiKeyEnv: string | null
  supportsPreassignedSessionId: boolean
}

export function registerAgentsIpc(
  profiles: AgentProfileStore,
  sessionStore: SessionStore,
  ptyManager: PtyManager,
  broadcastToAll: (channel: string, ...args: unknown[]) => void
): void {
  /** Which agents exist and whether their CLI is actually installed. */
  ipcMain.handle('agents:catalog', async (): Promise<AgentCatalogEntry[]> => {
    return AGENT_KINDS.map((kind) => {
      const adapter = getAdapter(kind)
      const binaryPath = adapter.resolveBinary()
      return {
        kind,
        displayName: adapter.displayName,
        installed: !!binaryPath,
        binaryPath,
        installHint: adapter.installHint,
        defaultModels: adapter.defaultModels,
        authMode: AGENT_AUTH_MODE[kind],
        authIsolation: AGENT_AUTH_ISOLATION[kind],
        authNote: AGENT_AUTH_NOTE[kind],
        apiKeyEnv: AGENT_API_KEY_ENV[kind] ?? null,
        supportsPreassignedSessionId: adapter.supportsPreassignedSessionId
      }
    })
  })

  /**
   * Import pre-existing conversations for every configured account, on request.
   *
   * Deliberately not run at startup: doing so buries a fresh install under
   * hundreds of old conversations. Safe to run repeatedly — already-known
   * conversation ids are skipped, and a transcript belonging to a session that is
   * still waiting for one is adopted rather than duplicated.
   */
  ipcMain.handle('agents:importExisting', async () => {
    const imported = await indexExistingSessions(sessionStore, profiles)
    log.info('Manual import complete', { imported })
    if (imported > 0) broadcastToAll('session:updated', '')
    return { imported }
  })

  ipcMain.handle('agents:profiles', async () => {
    return profiles.info().map((profile) => ({
      ...profile,
      resolvedDir: ProfileStoreClass.resolvedDir(profile),
      isDefault: profiles.getDefaultId(profile.kind) === profile.id
    }))
  })

  ipcMain.handle(
    'agents:addProfile',
    async (_event, input: { kind: AgentKind; label: string; apiKeyEnv?: string }) => {
      if (!isAgentKind(input?.kind)) return { error: 'Unknown agent kind' }
      const profile = profiles.add(input)
      broadcastToAll('agents:profilesChanged')
      return { profile }
    }
  )

  ipcMain.handle('agents:removeProfile', async (_event, id: string) => {
    profiles.remove(id)
    broadcastToAll('agents:profilesChanged')
  })

  ipcMain.handle('agents:renameProfile', async (_event, id: string, label: string) => {
    profiles.rename(id, label)
    broadcastToAll('agents:profilesChanged')
  })

  ipcMain.handle('agents:setProfileDir', async (_event, id: string, dir: string) => {
    profiles.setDir(id, dir)
    broadcastToAll('agents:profilesChanged')
  })

  ipcMain.handle('agents:setDefaultProfile', async (_event, kind: AgentKind, id: string) => {
    if (!isAgentKind(kind)) return
    profiles.setDefault(kind, id)
    broadcastToAll('agents:profilesChanged')
  })

  /**
   * Start an interactive login for a profile.
   *
   * Creates a real session in the grid running the agent under that profile's env,
   * so the CLI's own browser/device flow happens in a normal terminal — Claude
   * needs `/login` typed inside its TUI, Codex and Cursor have `login`
   * subcommands. The app never touches credentials itself; each CLI writes them
   * into the directory we pointed it at.
   */
  ipcMain.handle('agents:startLogin', async (_event, profileId: string) => {
    const profile = profiles.get(profileId)
    if (!profile) return { error: 'Profile not found' }

    const adapter = getAdapter(profile.kind)
    if (!ptyManager.isTestMode() && !adapter.resolveBinary()) {
      return {
        error: `${adapter.displayName} CLI not found. Install it with: ${adapter.installHint}`
      }
    }

    const cwd = os.homedir()
    const session = sessionStore.create({
      id: randomUUID(),
      cwd,
      agentKind: profile.kind,
      profileId: profile.id,
      name: `Log in · ${AGENT_LABELS[profile.kind]} · ${profile.label}`
    })

    if (!sessionStore.lock(session.id)) {
      return { error: 'Session is locked by another instance' }
    }

    const launch = adapter.buildLoginLaunch(profile, cwd)
    const pid = ptyManager.create(session.id, { cwd, cols: 100, rows: 30, launch })
    sessionStore.update(session.id, { pid, status: 'running' })

    log.info('Login session started', { profileId, kind: profile.kind, sessionId: session.id })
    return {
      session: sessionStore.getById(session.id),
      // Claude has no login subcommand; the user types /login in the TUI.
      hint: profile.kind === 'claude' ? 'Type /login in this session to sign in.' : null
    }
  })
}
