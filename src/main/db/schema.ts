import type Database from 'better-sqlite3'

/**
 * Columns added after the original schema shipped. Every one is nullable or has a
 * default, so an existing database upgrades in place without a rewrite.
 */
const ADDITIVE_COLUMNS: { name: string; ddl: string }[] = [
  { name: 'remote_host', ddl: 'ALTER TABLE sessions ADD COLUMN remote_host TEXT' },
  {
    name: 'agent_kind',
    ddl: "ALTER TABLE sessions ADD COLUMN agent_kind TEXT NOT NULL DEFAULT 'claude'"
  },
  { name: 'profile_id', ddl: 'ALTER TABLE sessions ADD COLUMN profile_id TEXT' },
  { name: 'model', ddl: 'ALTER TABLE sessions ADD COLUMN model TEXT' },
  { name: 'agent_session_id', ddl: 'ALTER TABLE sessions ADD COLUMN agent_session_id TEXT' },
  { name: 'origin_session_id', ddl: 'ALTER TABLE sessions ADD COLUMN origin_session_id TEXT' },
  { name: 'origin_agent_kind', ddl: 'ALTER TABLE sessions ADD COLUMN origin_agent_kind TEXT' },
  { name: 'handoff_path', ddl: 'ALTER TABLE sessions ADD COLUMN handoff_path TEXT' },
  // Persisted so ⚡ survives a reopen, a fork, and an app restart. It used to live
  // only in renderer memory, which meant clicking a session in the sidebar
  // silently relaunched it with approvals back on.
  {
    name: 'dangerous_mode',
    ddl: 'ALTER TABLE sessions ADD COLUMN dangerous_mode INTEGER NOT NULL DEFAULT 0'
  }
]

export function runMigrations(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      name TEXT,
      cwd TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'idle',
      pid INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_output_preview TEXT,
      claude_session_id TEXT,
      locked_by TEXT,
      remote_host TEXT,
      agent_kind TEXT NOT NULL DEFAULT 'claude',
      profile_id TEXT,
      model TEXT,
      agent_session_id TEXT,
      origin_session_id TEXT,
      origin_agent_kind TEXT,
      handoff_path TEXT,
      dangerous_mode INTEGER NOT NULL DEFAULT 0
    )
  `)

  const columns = new Set(
    (db.prepare('PRAGMA table_info(sessions)').all() as { name: string }[]).map((c) => c.name)
  )
  for (const column of ADDITIVE_COLUMNS) {
    if (!columns.has(column.name)) db.exec(column.ddl)
  }

  // Backfill the agent-neutral id from the original claude-only column. Sessions
  // predating multi-agent support are all Claude sessions by definition.
  db.exec(`
    UPDATE sessions
       SET agent_session_id = claude_session_id
     WHERE agent_session_id IS NULL
       AND claude_session_id IS NOT NULL
  `)
}
