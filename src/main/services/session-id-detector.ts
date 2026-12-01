import fs from 'node:fs'
import type { AgentKind, AgentProfile } from '../../shared/agents'
import type { AgentAdapter, TranscriptSnapshot } from './agents'
import { log } from './logger'

/**
 * Conversation ids already claimed by a detection or an explicit resume, keyed by
 * agent kind. Prevents two concurrent spawns in the same cwd from both claiming
 * the same newly-appeared transcript — and keying by kind means a Codex id can
 * never block a Claude one that happens to share a uuid.
 */
const claimedIds = new Map<AgentKind, Set<string>>()

function claimSet(kind: AgentKind): Set<string> {
  let set = claimedIds.get(kind)
  if (!set) {
    set = new Set()
    claimedIds.set(kind, set)
  }
  return set
}

export function claimSessionId(kind: AgentKind, id: string): void {
  claimSet(kind).add(id)
}

/** Test seam: drop all claims. */
export function resetClaims(): void {
  claimedIds.clear()
}

export function snapshotTranscripts(
  adapter: AgentAdapter,
  profile: AgentProfile,
  cwd: string
): TranscriptSnapshot {
  const snapshot = adapter.snapshotTranscripts(profile, cwd)
  log.info('Detection: snapshot taken', {
    kind: adapter.kind,
    root: adapter.transcriptRoot(profile, cwd),
    count: snapshot.size
  })
  return snapshot
}

/**
 * Find a transcript that is not in the pre-spawn snapshot and has not already
 * been claimed by a concurrent detection.
 */
export function findNewSessionId(
  adapter: AgentAdapter,
  profile: AgentProfile,
  cwd: string,
  snapshot: TranscriptSnapshot
): string | null {
  const claimed = claimSet(adapter.kind)
  let current: TranscriptSnapshot
  try {
    current = adapter.snapshotTranscripts(profile, cwd)
  } catch {
    return null
  }
  for (const relPath of current) {
    if (snapshot.has(relPath)) continue
    const id = adapter.sessionIdFromTranscriptPath(relPath)
    if (!id || claimed.has(id)) continue
    log.info('Detection: found new transcript', { kind: adapter.kind, relPath, id })
    return id
  }
  return null
}

export interface DetectOptions {
  intervalMs?: number
  /**
   * Hard ceiling, as a backstop only. Detection normally ends when
   * `shouldContinue` goes false (the PTY died), not on this timeout.
   */
  maxWaitMs?: number
  /**
   * Keep watching while this returns true — normally "the session's PTY is still
   * alive". Defaults to a bounded window for callers that have no PTY to watch.
   */
  shouldContinue?: () => boolean
}

/**
 * Detect the conversation id of a freshly spawned agent that cannot be told its
 * id up front (Codex, Cursor).
 *
 * Polls rather than fs.watch: Codex's tree is date-nested, so the file may appear
 * inside a directory that does not exist at spawn time, and a watcher on a missing
 * directory never fires.
 *
 * Crucially this watches for as long as the session lives rather than for a fixed
 * window after spawn. Verified against the real CLI: an interactive Codex session
 * writes **no rollout at all until the first user message**, which can be minutes
 * after launch. A fixed ~30s window left such sessions permanently unresumable.
 */
export async function detectSessionId(
  adapter: AgentAdapter,
  profile: AgentProfile,
  cwd: string,
  snapshot: TranscriptSnapshot,
  options: DetectOptions = {}
): Promise<string | null> {
  const intervalMs = options.intervalMs ?? 2000
  const maxWaitMs = options.maxWaitMs ?? 12 * 60 * 60 * 1000
  const shouldContinue = options.shouldContinue ?? (() => true)
  const root = adapter.transcriptRoot(profile, cwd)
  const deadline = Date.now() + maxWaitMs

  log.info('Detection start', { kind: adapter.kind, root, existingCount: snapshot.size })

  let polls = 0
  while (Date.now() < deadline) {
    // Check before sleeping too, so a session that dies immediately still gets
    // one final scan below rather than waiting out an interval.
    if (!shouldContinue()) break
    await new Promise((r) => setTimeout(r, intervalMs))
    polls++
    const id = findNewSessionId(adapter, profile, cwd, snapshot)
    if (id) {
      claimSessionId(adapter.kind, id)
      log.info('Detection success', { kind: adapter.kind, id, polls })
      return id
    }
  }

  // Final scan: the agent may have flushed its transcript on the way out, after
  // the last poll but before the PTY was reaped.
  const late = findNewSessionId(adapter, profile, cwd, snapshot)
  if (late) {
    claimSessionId(adapter.kind, late)
    log.info('Detection success (final scan after exit)', { kind: adapter.kind, id: late })
    return late
  }

  log.warn('Detection gave up', {
    kind: adapter.kind,
    cwd,
    polls,
    rootExists: fs.existsSync(root)
  })
  return null
}
