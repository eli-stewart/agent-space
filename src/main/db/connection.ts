import Database from 'better-sqlite3'
import { app } from 'electron'
import path from 'node:path'
import { runMigrations } from './schema'

export function createDatabase(dbPath?: string): Database.Database {
  const resolvedPath =
    dbPath ??
    process.env.CLAUDE_SM_TEST_DB_PATH ??
    path.join(app.getPath('userData'), 'sessions.db')
  const db = new Database(resolvedPath)
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')
  runMigrations(db)
  return db
}
