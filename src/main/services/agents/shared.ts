import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** Expand a leading `~` so profile config dirs can be stored portably. */
export function expandHome(p: string): string {
  if (p === '~') return os.homedir()
  if (p.startsWith('~/')) return path.join(os.homedir(), p.slice(2))
  return p
}

/**
 * Find an executable by name across a candidate PATH plus explicit fallbacks.
 * Packaged .app bundles inherit a minimal PATH, and both Codex and Cursor
 * install outside it (Codex ships inside its .app; cursor-agent lands in
 * ~/.local/bin), so an explicit fallback list is required, not a nicety.
 */
export function findExecutable(name: string, extraCandidates: string[] = []): string | null {
  const fromPath = (process.env.PATH || '').split(path.delimiter).filter(Boolean)
  const common = [
    path.join(os.homedir(), '.local', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin'
  ]
  for (const dir of [...fromPath, ...common]) {
    const candidate = path.join(dir, name)
    if (isExecutable(candidate)) return candidate
  }
  for (const candidate of extraCandidates) {
    if (isExecutable(candidate)) return candidate
  }
  return null
}

function isExecutable(candidate: string): boolean {
  try {
    const stat = fs.statSync(candidate)
    if (!stat.isFile()) return false
    fs.accessSync(candidate, fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** Recursively list files under `root`, returned as paths relative to root. */
export function listFilesRecursive(
  root: string,
  predicate: (relPath: string) => boolean,
  maxDepth = 6
): string[] {
  const out: string[] = []
  const walk = (dir: string, rel: string, depth: number): void => {
    if (depth > maxDepth) return
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const childRel = rel ? path.posix.join(rel, entry.name) : entry.name
      if (entry.isDirectory()) {
        walk(path.join(dir, entry.name), childRel, depth + 1)
      } else if (predicate(childRel)) {
        out.push(childRel)
      }
    }
  }
  walk(root, '', 0)
  return out
}

/** Truncate a string to `limit` chars with a visible marker. */
export function truncate(text: string, limit: number): string {
  if (text.length <= limit) return text
  return `${text.slice(0, limit)}\n…[truncated ${text.length - limit} chars]`
}

/** Collapse whitespace for one-line previews. */
export function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/**
 * Envelope tags these CLIs inject into the message stream as if the user had
 * typed them: plugin catalogues, app/environment context, tool-result wrappers,
 * slash-command plumbing. They are not user intent, and letting one through makes
 * a handoff brief open with "Here is a list of plugins that are available" instead
 * of the actual task — observed on a real Codex rollout.
 */
const ENVELOPE_PREFIXES = [
  '<recommended_plugins>',
  '<app-context>',
  '<environment_context>',
  '<user_instructions>',
  '<system-reminder>',
  '<local-command',
  '<command-name>',
  '<command-message>',
  '<budget:'
]

export function isHarnessEnvelope(text: string): boolean {
  const trimmed = text.trimStart()
  if (ENVELOPE_PREFIXES.some((prefix) => trimmed.startsWith(prefix))) return true
  // Tool-result payloads are never prose the next agent should read as a prompt.
  if (trimmed.includes('tool_use_id')) return true
  return false
}

/**
 * Pull text out of the content shapes these agents use: a bare string, or an
 * array of blocks each carrying `text`.
 */
export function extractText(content: unknown): string | null {
  if (typeof content === 'string') return content || null
  if (Array.isArray(content)) {
    const parts: string[] = []
    for (const block of content) {
      if (!block || typeof block !== 'object') continue
      const text = (block as { text?: unknown }).text
      if (typeof text === 'string' && text) parts.push(text)
    }
    if (parts.length) return parts.join('\n')
  }
  return null
}

/**
 * Read only the first `headBytes` of a JSONL file.
 *
 * Metadata (cwd, the first user message, session ids) lives at the top of every
 * agent's transcript, so anything that only needs metadata must use this rather
 * than reading whole files. Real numbers from one machine: 3484 Claude transcripts
 * totalling 5.2 GB and 48 Codex rollouts totalling 287 MB — reading those in full
 * at startup hung the main process.
 */
export function readJsonlHead(
  file: string,
  onObject: (obj: Record<string, unknown>) => void,
  headBytes = 512 * 1024
): void {
  let fd: number | null = null
  try {
    fd = fs.openSync(file, 'r')
    const buf = Buffer.alloc(headBytes)
    const bytes = fs.readSync(fd, buf, 0, headBytes, 0)
    forEachJsonLine(buf.toString('utf-8', 0, bytes), onObject)
  } catch {
    // Unreadable file: callers treat missing metadata as "skip".
  } finally {
    if (fd !== null) fs.closeSync(fd)
  }
}

/**
 * Read a JSONL file line by line, tolerating malformed lines. Reads the tail when
 * the file exceeds `maxBytes`, because callers that want whole-file content (the
 * handoff digest) care about the most recent exchanges.
 */
export function readJsonl(
  file: string,
  onObject: (obj: Record<string, unknown>) => void,
  maxBytes = 8 * 1024 * 1024
): void {
  let raw: string
  try {
    const stat = fs.statSync(file)
    if (stat.size > maxBytes) {
      // Transcripts can reach hundreds of MB. Read the tail, which holds the
      // recent exchanges a handoff actually needs.
      const fd = fs.openSync(file, 'r')
      try {
        const buf = Buffer.alloc(maxBytes)
        const bytes = fs.readSync(fd, buf, 0, maxBytes, stat.size - maxBytes)
        raw = buf.toString('utf-8', 0, bytes)
      } finally {
        fs.closeSync(fd)
      }
    } else {
      raw = fs.readFileSync(file, 'utf-8')
    }
  } catch {
    return
  }
  forEachJsonLine(raw, onObject)
}

function forEachJsonLine(raw: string, onObject: (obj: Record<string, unknown>) => void): void {
  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const obj = JSON.parse(trimmed)
      if (obj && typeof obj === 'object') onObject(obj as Record<string, unknown>)
    } catch {
      // Partial line at a byte boundary, or a torn write. Skip.
    }
  }
}
