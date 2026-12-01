import type Database from 'better-sqlite3'
import type { Session, SearchPayload } from '../../shared/types'
import type { AgentKind } from '../../shared/agents'
import { DEFAULT_AGENT_KIND, isAgentKind } from '../../shared/agents'
import { log } from './logger'

interface SessionRow {
  id: string
  name: string | null
  cwd: string
  status: string
  pid: number | null
  created_at: string
  updated_at: string
  last_output_preview: string | null
  claude_session_id: string | null
  locked_by: string | null
  remote_host: string | null
  agent_kind: string | null
  profile_id: string | null
  model: string | null
  agent_session_id: string | null
  origin_session_id: string | null
  origin_agent_kind: string | null
  handoff_path: string | null
  dangerous_mode: number | null
}

function toAgentKind(value: string | null): AgentKind {
  return isAgentKind(value) ? value : DEFAULT_AGENT_KIND
}

function rowToSession(row: SessionRow): Session {
  // Rows written before multi-agent support only have claude_session_id; the
  // migration backfills agent_session_id, but tolerate either being the source
  // of truth so a partially-migrated row still resumes.
  const agentSessionId = row.agent_session_id ?? row.claude_session_id
  return {
    id: row.id,
    name: row.name,
    cwd: row.cwd,
    status: row.status as Session['status'],
    pid: row.pid,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastOutputPreview: row.last_output_preview,
    agentSessionId,
    // Deprecated alias kept in sync for the herd-control HTTP consumers.
    claudeSessionId: agentSessionId,
    lockedBy: row.locked_by,
    remoteHost: row.remote_host,
    agentKind: toAgentKind(row.agent_kind),
    profileId: row.profile_id,
    model: row.model,
    originSessionId: row.origin_session_id,
    originAgentKind: row.origin_agent_kind ? toAgentKind(row.origin_agent_kind) : null,
    handoffPath: row.handoff_path,
    dangerousMode: row.dangerous_mode === 1
  }
}

export class SessionStore {
  private stmtCreate: Database.Statement
  private stmtGetById: Database.Statement
  private stmtGetAll: Database.Statement
  private stmtDelete: Database.Statement
  private stmtLock: Database.Statement
  private stmtUnlock: Database.Statement
  private stmtUnlockAll: Database.Statement
  private stmtGetLocked: Database.Statement
  private stmtClearStaleLock: Database.Statement
  private stmtResetOwned: Database.Statement
  private stmtFindByClaudeId: Database.Statement

  constructor(
    private db: Database.Database,
    private instanceId: string
  ) {
    this.stmtCreate = db.prepare(
      `INSERT INTO sessions (
         id, cwd, status, remote_host, agent_kind, profile_id, model,
         origin_session_id, origin_agent_kind, handoff_path, name, dangerous_mode,
         created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`
    )
    this.stmtGetById = db.prepare('SELECT * FROM sessions WHERE id = ?')
    this.stmtGetAll = db.prepare('SELECT * FROM sessions ORDER BY updated_at DESC')
    this.stmtDelete = db.prepare('DELETE FROM sessions WHERE id = ?')
    this.stmtLock = db.prepare(
      'UPDATE sessions SET locked_by = ? WHERE id = ? AND (locked_by IS NULL OR locked_by = ?)'
    )
    this.stmtUnlock = db.prepare(
      'UPDATE sessions SET locked_by = NULL WHERE id = ? AND locked_by = ?'
    )
    this.stmtUnlockAll = db.prepare('UPDATE sessions SET locked_by = NULL WHERE locked_by = ?')
    this.stmtGetLocked = db.prepare(
      'SELECT id, pid, locked_by FROM sessions WHERE locked_by IS NOT NULL'
    )
    this.stmtClearStaleLock = db.prepare(
      'UPDATE sessions SET locked_by = NULL, status = ?, pid = NULL WHERE id = ?'
    )
    this.stmtResetOwned = db.prepare(
      'UPDATE sessions SET status = ?, pid = NULL, locked_by = NULL WHERE locked_by = ?'
    )
    this.stmtFindByClaudeId = db.prepare(
      'SELECT * FROM sessions WHERE agent_session_id = ? OR claude_session_id = ? LIMIT 1'
    )
  }

  create(session: {
    id: string
    cwd: string
    remoteHost?: string | null
    agentKind?: AgentKind
    profileId?: string | null
    model?: string | null
    originSessionId?: string | null
    originAgentKind?: AgentKind | null
    handoffPath?: string | null
    name?: string | null
    dangerousMode?: boolean
  }): Session {
    const agentKind = session.agentKind ?? DEFAULT_AGENT_KIND
    log.info('Session create', {
      id: session.id,
      cwd: session.cwd,
      remoteHost: session.remoteHost ?? null,
      agentKind,
      profileId: session.profileId ?? null
    })
    this.stmtCreate.run(
      session.id,
      session.cwd,
      'idle',
      session.remoteHost ?? null,
      agentKind,
      session.profileId ?? null,
      session.model ?? null,
      session.originSessionId ?? null,
      session.originAgentKind ?? null,
      session.handoffPath ?? null,
      session.name ?? null,
      // better-sqlite3 refuses to bind booleans, so store 0/1.
      session.dangerousMode ? 1 : 0
    )
    const row = this.stmtGetById.get(session.id) as SessionRow
    if (!row) throw new Error(`Failed to create session ${session.id}`)
    return rowToSession(row)
  }

  getById(id: string): Session | null {
    const row = this.stmtGetById.get(id) as SessionRow | undefined
    return row ? rowToSession(row) : null
  }

  getAll(): Session[] {
    const rows = this.stmtGetAll.all() as SessionRow[]
    return rows.map(rowToSession)
  }

  update(id: string, fields: Partial<Session>): void {
    log.info('Session update', { id, fields: Object.keys(fields) })
    const setClauses: string[] = []
    const values: unknown[] = []

    const columnMap: Record<string, string> = {
      name: 'name',
      cwd: 'cwd',
      status: 'status',
      pid: 'pid',
      lastOutputPreview: 'last_output_preview',
      lockedBy: 'locked_by',
      remoteHost: 'remote_host',
      agentKind: 'agent_kind',
      profileId: 'profile_id',
      model: 'model',
      originSessionId: 'origin_session_id',
      originAgentKind: 'origin_agent_kind',
      handoffPath: 'handoff_path'
    }

    for (const [key, column] of Object.entries(columnMap)) {
      if (key in fields) {
        setClauses.push(`${column} = ?`)
        values.push(fields[key as keyof Session] ?? null)
      }
    }

    // Handled outside the generic loop: better-sqlite3 cannot bind a boolean.
    if ('dangerousMode' in fields) {
      setClauses.push('dangerous_mode = ?')
      values.push(fields.dangerousMode ? 1 : 0)
    }

    // The conversation id is written to both columns so the deprecated
    // claude_session_id stays truthful for external readers of the DB and for
    // the herd-control HTTP payload. `claudeSessionId` is accepted as an input
    // alias too, since callers predating the rename still send it.
    const idKey = 'agentSessionId' in fields ? 'agentSessionId' : 'claudeSessionId'
    if (idKey in fields) {
      const value = fields[idKey as keyof Session] ?? null
      setClauses.push('agent_session_id = ?', 'claude_session_id = ?')
      values.push(value, value)
    }

    if (setClauses.length === 0) return

    // Always touch updated_at
    setClauses.push("updated_at = datetime('now')")
    values.push(id)

    this.db.prepare(`UPDATE sessions SET ${setClauses.join(', ')} WHERE id = ?`).run(...values)
  }

  delete(id: string): void {
    log.info('Session delete', { id })
    this.stmtDelete.run(id)
  }

  search(payload: SearchPayload): Session[] {
    if (payload.dirFilter) {
      const rows = this.db
        .prepare('SELECT * FROM sessions WHERE cwd LIKE ? ORDER BY updated_at DESC')
        .all(`${payload.dirFilter}%`) as SessionRow[]
      return rows.map(rowToSession)
    }
    if (payload.text) {
      const pattern = `%${payload.text}%`
      const rows = this.db
        .prepare('SELECT * FROM sessions WHERE name LIKE ? OR cwd LIKE ? ORDER BY updated_at DESC')
        .all(pattern, pattern) as SessionRow[]
      return rows.map(rowToSession)
    }
    return this.getAll()
  }

  lock(sessionId: string): boolean {
    const result = this.stmtLock.run(this.instanceId, sessionId, this.instanceId)
    log.info('Session lock', { sessionId, success: result.changes > 0 })
    return result.changes > 0
  }

  unlock(sessionId: string): void {
    log.info('Session unlock', { sessionId })
    this.stmtUnlock.run(sessionId, this.instanceId)
  }

  unlockAll(): void {
    this.stmtUnlockAll.run(this.instanceId)
  }

  findByAgentSessionId(agentSessionId: string): Session | null {
    const row = this.stmtFindByClaudeId.get(agentSessionId, agentSessionId) as
      | SessionRow
      | undefined
    return row ? rowToSession(row) : null
  }

  /** @deprecated Use findByAgentSessionId. */
  findByClaudeSessionId(claudeSessionId: string): Session | null {
    return this.findByAgentSessionId(claudeSessionId)
  }

  /**
   * Every agent-side conversation id currently linked to a session row, scoped to
   * one agent kind so a Codex id can never mask a Claude one during recovery.
   */
  getUsedAgentSessionIds(agentKind?: AgentKind): Set<string> {
    const rows = (
      agentKind
        ? this.db
            .prepare(
              `SELECT COALESCE(agent_session_id, claude_session_id) AS id
                 FROM sessions
                WHERE COALESCE(agent_session_id, claude_session_id) IS NOT NULL
                  AND agent_kind = ?`
            )
            .all(agentKind)
        : this.db
            .prepare(
              `SELECT COALESCE(agent_session_id, claude_session_id) AS id
                 FROM sessions
                WHERE COALESCE(agent_session_id, claude_session_id) IS NOT NULL`
            )
            .all()
    ) as { id: string }[]
    return new Set(rows.map((r) => r.id))
  }

  /** @deprecated Use getUsedAgentSessionIds. */
  getUsedClaudeSessionIds(): Set<string> {
    return this.getUsedAgentSessionIds()
  }

  /**
   * A session row that is waiting for a conversation id: same agent and cwd, no
   * transcript linked yet.
   *
   * Exists so discovering an orphaned transcript can complete the row it belongs
   * to instead of adding a second, near-identical entry. That happens whenever the
   * app closes between an agent writing its first transcript and detection noticing
   * — most visibly right after a cross-agent fork.
   *
   * Newest first, since a stale empty row from weeks ago is a worse guess than the
   * one just created. `excludeIds` lets a caller avoid adopting the same row twice
   * while walking several transcripts.
   */
  findAdoptableSession(criteria: {
    agentKind: AgentKind
    cwd: string
    profileId?: string | null
    excludeIds?: Set<string>
  }): Session | null {
    const rows = this.db
      .prepare(
        `SELECT * FROM sessions
          WHERE agent_kind = ?
            AND cwd = ?
            AND agent_session_id IS NULL
            AND claude_session_id IS NULL
          ORDER BY updated_at DESC`
      )
      .all(criteria.agentKind, criteria.cwd) as SessionRow[]

    for (const row of rows) {
      if (criteria.excludeIds?.has(row.id)) continue
      // Only match across accounts when the row never named one; otherwise a
      // transcript from one login could be attached to a session on another.
      if (row.profile_id && criteria.profileId && row.profile_id !== criteria.profileId) continue
      return rowToSession(row)
    }
    return null
  }

  isLockedByOther(sessionId: string): boolean {
    const row = this.stmtGetById.get(sessionId) as SessionRow | undefined
    if (!row) return false
    return row.locked_by !== null && row.locked_by !== this.instanceId
  }

  resetOwnedSessions(): void {
    this.stmtResetOwned.run('idle', this.instanceId)
  }

  clearStaleLocks(): void {
    const locked = this.stmtGetLocked.all() as {
      id: string
      pid: number | null
      locked_by: string
    }[]
    log.info('clearStaleLocks start', { lockedCount: locked.length })
    for (const row of locked) {
      // Locks from other instances are always stale — the old instance is gone
      if (row.locked_by !== this.instanceId) {
        log.info('clearStaleLocks: clearing foreign lock', {
          sessionId: row.id,
          lockedBy: row.locked_by
        })
        this.stmtClearStaleLock.run('idle', row.id)
        continue
      }
      // For our own locks, check if the PID is still alive
      if (row.pid) {
        try {
          process.kill(row.pid, 0)
        } catch {
          log.info('clearStaleLocks: clearing dead PID lock', { sessionId: row.id, pid: row.pid })
          this.stmtClearStaleLock.run('idle', row.id)
        }
      }
    }
  }
}
