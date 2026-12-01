import fs from 'node:fs'
import path from 'node:path'
import type { AgentKind, AgentProfile } from '../../shared/agents'
import { getAdapter } from './agents'
import { oneLine } from './agents/shared'
import { log } from './logger'

export interface RecoveryCandidate {
  /** Agent-side conversation id. Field name kept for the existing IPC shape. */
  claudeSessionId: string
  agentSessionId: string
  agentKind: AgentKind
  mtimeMs: number
  sizeBytes: number
  preview: string // first human message, truncated
  linkedToOther: boolean // already the conversation id of a different session row
}

/**
 * Candidate transcripts for a session whose conversation id was lost. Lists every
 * transcript this agent+profile has for the session's cwd, newest first, flagging
 * ones already linked to a different session row so the user doesn't double-assign.
 */
export function findRecoveryCandidates(
  agentKind: AgentKind,
  profile: AgentProfile,
  cwd: string,
  idsInUse: Set<string>,
  limit = 40
): RecoveryCandidate[] {
  const adapter = getAdapter(agentKind)
  const root = adapter.transcriptRoot(profile, cwd)
  let relPaths: string[]
  try {
    relPaths = [...adapter.snapshotTranscripts(profile, cwd)]
  } catch {
    log.warn('recovery: transcript root unreadable', { root, agentKind })
    return []
  }
  return scanTranscripts(agentKind, root, relPaths, idsInUse, limit)
}

/**
 * Rank a known set of transcript paths into recovery candidates. Split out from
 * profile/adapter resolution so it can be exercised against a plain directory.
 */
export function scanTranscripts(
  agentKind: AgentKind,
  root: string,
  relPaths: string[],
  idsInUse: Set<string>,
  limit = 40
): RecoveryCandidate[] {
  const adapter = getAdapter(agentKind)
  const candidates: RecoveryCandidate[] = []
  for (const relPath of relPaths) {
    const id = adapter.sessionIdFromTranscriptPath(relPath)
    if (!id) continue
    const full = path.join(root, relPath)
    let stat: fs.Stats
    try {
      stat = fs.statSync(full)
    } catch {
      continue
    }
    candidates.push({
      claudeSessionId: id,
      agentSessionId: id,
      agentKind,
      mtimeMs: stat.mtimeMs,
      sizeBytes: stat.size,
      preview: firstUserMessage(agentKind, full),
      linkedToOther: idsInUse.has(id)
    })
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs)
  return candidates.slice(0, limit)
}

/**
 * Best-effort first human message from a transcript, for previewing. Delegates to
 * the agent's own parser rather than assuming a format, so this works for Codex
 * rollouts and Cursor stores as well as Claude jsonl.
 *
 * Uses the bounded metadata read, not the full parse: this runs once per candidate
 * and a recovery list can hold 40 of them, some hundreds of megabytes each.
 */
export function firstUserMessage(agentKind: AgentKind, filePath: string): string {
  try {
    const meta = getAdapter(agentKind).readTranscriptMeta(filePath)
    if (!meta.firstUserMessage) return '(no readable prompt)'
    return oneLine(meta.firstUserMessage).slice(0, 140)
  } catch {
    return '(unreadable)'
  }
}
