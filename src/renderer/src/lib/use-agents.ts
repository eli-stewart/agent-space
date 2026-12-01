import { useCallback, useEffect, useState } from 'react'
import type { AgentKind, AgentProfileInfo } from '../../../shared/agents'

export interface AgentCatalogEntry {
  kind: AgentKind
  displayName: string
  installed: boolean
  binaryPath: string | null
  installHint: string
  defaultModels: string[]
  authMode: 'config-dir' | 'api-key'
  authIsolation: 'complete' | 'partial' | 'key-only'
  authNote: string | null
  apiKeyEnv: string | null
  supportsPreassignedSessionId: boolean
}

export interface ProfileInfo extends AgentProfileInfo {
  resolvedDir: string
  isDefault: boolean
}

/**
 * Agent catalog (which CLIs are installed) plus the account list, refreshed
 * whenever the main process reports a profile change — including after a login
 * session finishes, so auth status stops being stale.
 */
export function useAgents(): {
  catalog: AgentCatalogEntry[]
  profiles: ProfileInfo[]
  refresh: () => void
  profilesFor: (kind: AgentKind) => ProfileInfo[]
} {
  const [catalog, setCatalog] = useState<AgentCatalogEntry[]>([])
  const [profiles, setProfiles] = useState<ProfileInfo[]>([])

  const refresh = useCallback(() => {
    void window.electronAPI.getAgentCatalog().then(setCatalog)
    void window.electronAPI.getAgentProfiles().then(setProfiles)
  }, [])

  useEffect(() => {
    refresh()
    return window.electronAPI.onProfilesChanged(refresh)
  }, [refresh])

  const profilesFor = useCallback(
    (kind: AgentKind) => profiles.filter((p) => p.kind === kind),
    [profiles]
  )

  return { catalog, profiles, refresh, profilesFor }
}
