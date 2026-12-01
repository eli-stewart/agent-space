import { app } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { log } from './logger'

/**
 * Renaming the app changes Electron's userData directory, which is derived from
 * the app name. Without migration the new app starts empty and every existing
 * session looks lost. Each rename is listed here, and the most recently used
 * database wins.
 */
const LEGACY_DIR_NAMES = [
  'Agent Space 2',
  'Agent Space',
  'agent-space',
  'cllama-herd',
  'Cllama Herd'
]

/** Files that make up the session database, including its WAL sidecars. */
const DB_FILES = ['sessions.db', 'sessions.db-wal', 'sessions.db-shm']

/**
 * Other state worth carrying forward. Agent accounts in particular are painful to
 * lose: each one is a separate login the user had to authenticate by hand.
 */
const EXTRA_FILES = ['agent-profiles.json']
const EXTRA_DIRS = ['handoffs']

export function migrateLegacyUserData(): void {
  const userData = app.getPath('userData')
  const targetDb = path.join(userData, 'sessions.db')
  if (fs.existsSync(targetDb)) return // already have data in the new location

  const appData = app.getPath('appData')
  let best: { dir: string; mtimeMs: number } | null = null
  for (const name of LEGACY_DIR_NAMES) {
    const dir = path.join(appData, name)
    if (path.resolve(dir) === path.resolve(userData)) continue // don't copy onto self
    if (!fs.existsSync(path.join(dir, 'sessions.db'))) continue
    // In WAL mode recent writes sit in the -wal sidecar, so sessions.db alone looks stale.
    const mtimeMs = Math.max(
      ...DB_FILES.map(
        (f) => fs.statSync(path.join(dir, f), { throwIfNoEntry: false })?.mtimeMs ?? 0
      )
    )
    if (!best || mtimeMs > best.mtimeMs) best = { dir, mtimeMs }
  }
  if (!best) return

  try {
    fs.mkdirSync(userData, { recursive: true })
    for (const f of [...DB_FILES, ...EXTRA_FILES]) {
      const src = path.join(best.dir, f)
      if (fs.existsSync(src)) fs.copyFileSync(src, path.join(userData, f))
    }
    for (const d of EXTRA_DIRS) {
      const src = path.join(best.dir, d)
      // Handoff briefs are referenced by absolute path from session rows, so they
      // have to move with the database or a forked session loses its brief.
      if (fs.existsSync(src)) fs.cpSync(src, path.join(userData, d), { recursive: true })
    }
    log.info('Migrated legacy user data', { from: best.dir, to: userData })
  } catch (err) {
    log.warn('User data migration failed', { error: String(err) })
  }
}
