import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { AgentKind, AgentProfile } from '../../shared/agents'
import type { SessionStore } from './session-store'
import type { AgentProfileStore } from './agent-profiles'
import { getAdapter } from './agents'
import { oneLine } from './agents/shared'
import { log } from './logger'

interface IndexEntry {
  sessionId: string
  summary?: string
  firstPrompt?: string
  projectPath?: string
}

/**
 * Import pre-existing conversations from every configured agent + profile so they
 * show up in the sidebar. Runs once at startup.
 *
 * Each agent is scanned through its own adapter, so this works across Claude
 * transcripts, Codex rollouts and Cursor chat stores without special-casing paths
 * here. Claude additionally gets its sessions-index.json read for nicer names.
 */
export async function indexExistingSessions(
  sessionStore: SessionStore,
  profiles: AgentProfileStore
): Promise<number> {
  log.info('Session indexing start')
  let imported = 0

  for (const profile of profiles.list()) {
    try {
      imported += await indexProfile(sessionStore, profile)
    } catch (error) {
      log.warn('Session indexing failed for profile', {
        profileId: profile.id,
        error: String(error)
      })
    }
  }

  log.info('Session indexing end', { imported })
  return imported
}

/**
 * Most transcripts a user has are old and will never be reopened, and scanning
 * every one is expensive: one real machine had 3484 Claude transcripts totalling
 * 5.2 GB. Import the newest window instead of the entire history.
 */
const MAX_IMPORT_PER_PROFILE = 400

async function indexProfile(sessionStore: SessionStore, profile: AgentProfile): Promise<number> {
  const adapter = getAdapter(profile.kind)
  const root = adapter.transcriptRoot(profile)
  if (!fs.existsSync(root)) return 0

  const known = sessionStore.getUsedAgentSessionIds(profile.kind)
  const candidates = enumerateTranscripts(profile.kind, root)
    .filter((c) => !known.has(c.agentSessionId))
    .sort((a, b) => b.mtimeMs - a.mtimeMs)

  const dropped = Math.max(0, candidates.length - MAX_IMPORT_PER_PROFILE)
  if (dropped > 0) {
    // Never silently truncate: a missing old session should be explainable.
    log.info('Session indexing: capped to newest transcripts', {
      profileId: profile.id,
      considered: MAX_IMPORT_PER_PROFILE,
      skippedOlder: dropped
    })
  }

  let imported = 0
  let adopted = 0
  // Rows already claimed in this pass, so two transcripts can't adopt the same one.
  const claimedRows = new Set<string>()

  for (const { relPath, agentSessionId } of candidates.slice(0, MAX_IMPORT_PER_PROFILE)) {
    const file = path.join(root, relPath)
    const meta = describeTranscript(profile.kind, file, relPath, root)
    if (!meta.cwd) continue
    // A transcript whose cwd no longer exists would produce a session that can't
    // be opened, so skip it rather than clutter the sidebar.
    if (!fs.existsSync(meta.cwd)) continue

    // Prefer completing a row that is already waiting for this transcript. Without
    // this, a session whose id was never captured (app closed before detection
    // noticed, common right after a fork) leaves a dead empty row behind and the
    // transcript reappears as a second entry.
    const orphan = sessionStore.findAdoptableSession({
      agentKind: profile.kind,
      cwd: meta.cwd,
      profileId: profile.id,
      excludeIds: claimedRows
    })
    if (orphan) {
      sessionStore.update(orphan.id, {
        agentSessionId,
        // Keep a name the user or a fork already chose; only fill a blank one.
        ...(orphan.name ? {} : meta.name ? { name: meta.name } : {})
      })
      claimedRows.add(orphan.id)
      known.add(agentSessionId)
      adopted++
      log.info('Session indexing: adopted orphaned transcript', {
        sessionId: orphan.id,
        agentSessionId,
        agentKind: profile.kind
      })
      continue
    }

    const id = randomUUID()
    sessionStore.create({
      id,
      cwd: meta.cwd,
      agentKind: profile.kind,
      profileId: profile.id,
      name: meta.name
    })
    sessionStore.update(id, { agentSessionId })
    known.add(agentSessionId)
    imported++
  }

  if (imported || adopted) {
    log.info('Session indexing: profile done', { profileId: profile.id, imported, adopted })
  }
  return imported
}

function enumerateTranscripts(
  kind: AgentKind,
  root: string
): { relPath: string; agentSessionId: string; mtimeMs: number }[] {
  const adapter = getAdapter(kind)
  const out: { relPath: string; agentSessionId: string; mtimeMs: number }[] = []
  // snapshotTranscripts is cwd-scoped; for indexing we want everything under the
  // profile, so walk the root ourselves and let the adapter interpret each path.
  const walk = (dir: string, rel: string, depth: number): void => {
    if (depth > 6) return
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const childRel = rel ? path.posix.join(rel, entry.name) : entry.name
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(full, childRel, depth + 1)
        continue
      }
      const id = adapter.sessionIdFromTranscriptPath(childRel)
      if (!id) continue
      let mtimeMs = 0
      try {
        mtimeMs = fs.statSync(full).mtimeMs
      } catch {
        continue
      }
      out.push({ relPath: childRel, agentSessionId: id, mtimeMs })
    }
  }
  walk(root, '', 0)
  return out
}

/**
 * Identify a transcript cheaply. Uses each adapter's bounded metadata read, never
 * the full parse: doing a full parse per file here read hundreds of megabytes at
 * startup and hung the main process.
 */
function describeTranscript(
  kind: AgentKind,
  file: string,
  relPath: string,
  root: string
): { cwd: string | null; name: string | null } {
  const adapter = getAdapter(kind)
  let meta: { cwd: string | null; firstUserMessage: string | null }
  try {
    meta = adapter.readTranscriptMeta(file)
  } catch {
    return { cwd: null, name: null }
  }

  if (kind === 'claude') {
    // Claude keeps a per-project index with summaries, which make far better
    // session names than a raw first prompt.
    const projectDir = path.dirname(path.join(root, relPath))
    const indexEntry = loadSessionIndex(projectDir).get(path.basename(relPath, '.jsonl'))
    const name =
      indexEntry?.summary ??
      (indexEntry?.firstPrompt ? indexEntry.firstPrompt.slice(0, 80) : null) ??
      (meta.firstUserMessage ? meta.firstUserMessage.slice(0, 80) : null)
    return { cwd: indexEntry?.projectPath || meta.cwd, name }
  }

  return {
    cwd: meta.cwd,
    name: meta.firstUserMessage ? oneLine(meta.firstUserMessage).slice(0, 80) : null
  }
}

function loadSessionIndex(projectDir: string): Map<string, IndexEntry> {
  const map = new Map<string, IndexEntry>()
  const indexPath = path.join(projectDir, 'sessions-index.json')

  try {
    if (!fs.existsSync(indexPath)) return map
    const data = JSON.parse(fs.readFileSync(indexPath, 'utf-8'))
    if (Array.isArray(data.entries)) {
      for (const entry of data.entries) {
        if (entry.sessionId) {
          map.set(entry.sessionId, entry)
        }
      }
    }
  } catch {
    // Ignore malformed index files
  }

  return map
}
