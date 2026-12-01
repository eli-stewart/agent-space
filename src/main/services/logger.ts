import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

// Product-named so a side-by-side v1 install does not interleave into the same
// file. Older logs stay under "Agent Space".
const LOG_DIR =
  process.env.AGENTSPACE_LOG_DIR ?? path.join(os.homedir(), 'Library', 'Logs', 'Agent Space 3')

function getLogPath(): string {
  const date = new Date().toISOString().slice(0, 10) // YYYY-MM-DD
  return path.join(LOG_DIR, `${date}.log`)
}

function ensureDir(): void {
  if (!fs.existsSync(LOG_DIR)) {
    fs.mkdirSync(LOG_DIR, { recursive: true })
  }
}

function write(level: string, msg: string, data?: unknown): void {
  try {
    ensureDir()
    const ts = new Date().toISOString()
    const line =
      data !== undefined
        ? `${ts} [${level}] ${msg} ${JSON.stringify(data)}\n`
        : `${ts} [${level}] ${msg}\n`
    fs.appendFileSync(getLogPath(), line)
  } catch {
    // Never let logging crash the app
  }
}

export const log = {
  info: (msg: string, data?: unknown) => write('INFO', msg, data),
  warn: (msg: string, data?: unknown) => write('WARN', msg, data),
  error: (msg: string, data?: unknown) => write('ERROR', msg, data)
}
