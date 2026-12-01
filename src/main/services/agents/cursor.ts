import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { AgentProfile, NormalizedTranscript, ProfileAuthStatus } from '../../../shared/agents'
import type {
  AgentAdapter,
  LaunchOptions,
  LaunchSpec,
  TranscriptMeta,
  TranscriptSnapshot
} from './types'
import {
  expandHome,
  extractText,
  findExecutable,
  isHarnessEnvelope,
  listFilesRecursive,
  oneLine,
  readJsonl,
  readJsonlHead
} from './shared'

export const CURSOR_DEFAULT_DATA_DIR = '~/.cursor'

function dataDir(profile: AgentProfile): string {
  return expandHome(profile.dataDir || CURSOR_DEFAULT_DATA_DIR)
}

/**
 * Cursor's md5-of-workspace-path keying, used for the sqlite chat store at
 * `~/.cursor/chats/<md5>/<chatId>/store.db`.
 *
 * Not used for reading history: verified by running a real chat, that store stays
 * under the home directory even when CURSOR_DATA_DIR is set, whereas the readable
 * JSONL transcript does move with it. Kept because it identifies the same chat ids.
 */
export function cursorWorkspaceHash(cwd: string): string {
  return crypto.createHash('md5').update(path.resolve(cwd)).digest('hex')
}

/**
 * How Cursor encodes a workspace path into a directory name: non-alphanumerics
 * become '-', runs collapse, and leading/trailing dashes are trimmed. Matches the
 * shipped bundle's canonical-workspace-path helper, confirmed against a real run.
 */
export function encodeWorkspaceDir(cwd: string): string {
  return path
    .resolve(cwd)
    .replace(/[^a-zA-Z0-9]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
}

/**
 * Readable transcripts live at
 *   <dataDir>/projects/<encoded-cwd>/agent-transcripts/<chatId>/<chatId>.jsonl
 * and honour CURSOR_DATA_DIR, so they are both parseable and per-account.
 */
function transcriptsRoot(profile: AgentProfile, cwd?: string): string {
  const base = path.join(dataDir(profile), 'projects')
  return cwd ? path.join(base, encodeWorkspaceDir(cwd), 'agent-transcripts') : base
}

/**
 * Where `cursor-agent login` records who is signed in. Tokens are NOT here —
 * verified by logging in for real: the CLI prints "Authentication tokens stored
 * securely" and puts them in the macOS keychain under the `cursor-access-token`
 * and `cursor-refresh-token` services, leaving only identity in this file.
 *
 * Deliberately read from the default dir rather than a profile's dataDir, because
 * the login is machine-wide: a keychain service name is a fixed string, so no
 * CURSOR_DATA_DIR can scope it.
 */
function cursorLoginIdentity(): string | null {
  try {
    const config = JSON.parse(
      fs.readFileSync(path.join(os.homedir(), '.cursor', 'cli-config.json'), 'utf-8')
    ) as { authInfo?: { email?: string; displayName?: string } }
    return config.authInfo?.email ?? config.authInfo?.displayName ?? null
  } catch {
    return null
  }
}

/**
 * Cursor CLI adapter.
 *
 * Account switching differs from the other two. `cursor-agent login` stores its
 * tokens in the macOS keychain, so no directory setting can separate credentials —
 * one login per machine. Auth resolution order in the bundle is
 * auth-token > api-key > login, so a profile switches accounts by supplying
 * CURSOR_API_KEY (or CURSOR_AUTH_TOKEN), which wins over the stored login.
 * CURSOR_DATA_DIR is still set so chat state stays separated per profile.
 */
export const cursorAdapter: AgentAdapter = {
  kind: 'cursor',
  displayName: 'Cursor',
  installHint: 'curl https://cursor.com/install -fsS | bash',
  supportsPreassignedSessionId: false,
  defaultModels: ['sonnet-4.5-thinking', 'gpt-5', 'claude-opus-4-8'],
  // Cursor shows the same class of first-run directory-trust prompt as Codex
  // ("Do you trust the contents of this directory?", offering --trust/--yolo/-f),
  // so the interactive-prompt guard matters here too, not just the floor.
  readyFloorMs: 5000,

  resolveBinary() {
    return findExecutable('cursor-agent', [
      path.join(os.homedir(), '.local', 'bin', 'cursor-agent')
    ])
  },

  buildLaunch(options: LaunchOptions): LaunchSpec {
    const args: string[] = []
    if (options.resumeSessionId) args.push('--resume', options.resumeSessionId)
    if (options.dangerousMode) args.push('--force')
    if (options.model) args.push('--model', options.model)
    args.push('--workspace', options.cwd)

    const env: Record<string, string | undefined> = {
      CURSOR_DATA_DIR: dataDir(options.profile)
    }
    // Only forward a credential when the profile names one AND it is present in
    // the ambient env. Keys are never persisted in the profiles file.
    const keyEnv = options.profile.apiKeyEnv
    if (keyEnv && process.env[keyEnv]) {
      env.CURSOR_API_KEY = process.env[keyEnv]
    }
    return { command: cursorAdapter.resolveBinary() ?? 'cursor-agent', args, env }
  },

  buildLoginLaunch(profile: AgentProfile): LaunchSpec {
    return {
      command: cursorAdapter.resolveBinary() ?? 'cursor-agent',
      args: ['login'],
      env: { CURSOR_DATA_DIR: dataDir(profile) }
    }
  },

  authStatus(profile: AgentProfile): ProfileAuthStatus {
    const keyEnv = profile.apiKeyEnv
    if (keyEnv && process.env[keyEnv]) return 'logged-in'
    // A report on the single machine-wide login, not on this profile: without an
    // API key every Cursor account here shares it. `identity()` names whose it is.
    return cursorLoginIdentity() ? 'logged-in' : 'logged-out'
  },

  identity(profile: AgentProfile): string | null {
    const keyEnv = profile.apiKeyEnv
    if (keyEnv && process.env[keyEnv]) return `via $${keyEnv}`
    return cursorLoginIdentity()
  },

  transcriptRoot(profile: AgentProfile, cwd?: string): string {
    return transcriptsRoot(profile, cwd)
  },

  snapshotTranscripts(profile: AgentProfile, cwd: string): TranscriptSnapshot {
    return new Set(
      listFilesRecursive(transcriptsRoot(profile, cwd), (rel) => rel.endsWith('.jsonl'), 3)
    )
  },

  findTranscript(profile: AgentProfile, agentSessionId: string, cwd: string): string | null {
    const direct = path.join(
      transcriptsRoot(profile, cwd),
      agentSessionId,
      `${agentSessionId}.jsonl`
    )
    if (fs.existsSync(direct)) return direct
    // The session may have been started elsewhere than the row records; scan the
    // account's whole projects tree for the chat id.
    const root = transcriptsRoot(profile)
    const hit = listFilesRecursive(root, (rel) => rel.endsWith(`${agentSessionId}.jsonl`), 5)
    return hit.length ? path.join(root, hit[0]) : null
  },

  sessionIdFromTranscriptPath(relPath: string): string | null {
    // <chatId>/<chatId>.jsonl
    if (!relPath.endsWith('.jsonl')) return null
    return path.posix.basename(relPath, '.jsonl') || null
  },

  readTranscript(file: string): NormalizedTranscript {
    const result: NormalizedTranscript = {
      agentSessionId: path.basename(file, '.jsonl'),
      cwd: null,
      messages: [],
      filesTouched: []
    }
    const files = new Set<string>()

    readJsonl(file, (obj) => {
      const role = obj.role
      if (role !== 'user' && role !== 'assistant') return // e.g. turn_ended markers
      const message = obj.message as { content?: unknown } | undefined
      const content = message?.content
      if (!Array.isArray(content)) return

      for (const block of content) {
        if (!block || typeof block !== 'object') continue
        const b = block as { type?: string; input?: Record<string, unknown> }
        if (b.type !== 'tool_use' || !b.input) continue
        // Same shape as Claude: the edited/read path is a named argument.
        const filePath = b.input.path ?? b.input.file_path ?? b.input.target_file
        if (typeof filePath === 'string') files.add(filePath)
      }

      const text = extractText(content)
      if (!text) return
      const cleaned = unwrapUserQuery(text)
      if (!cleaned || isHarnessEnvelope(cleaned)) return
      result.messages.push({ role, text: cleaned })
    })

    result.filesTouched = [...files]
    // The transcript carries no cwd field; it is implied by its directory.
    result.cwd = cwdFromTranscriptPath(file)
    return result
  },

  readTranscriptMeta(file: string): TranscriptMeta {
    const meta: TranscriptMeta = { cwd: cwdFromTranscriptPath(file), firstUserMessage: null }
    readJsonlHead(file, (obj) => {
      if (meta.firstUserMessage || obj.role !== 'user') return
      const message = obj.message as { content?: unknown } | undefined
      const text = extractText(message?.content)
      if (!text) return
      const cleaned = unwrapUserQuery(text)
      if (cleaned && !isHarnessEnvelope(cleaned)) meta.firstUserMessage = oneLine(cleaned)
    })
    return meta
  }
}

/**
 * Cursor wraps each prompt as
 *   <timestamp>…</timestamp>\n<user_query>\nthe actual prompt\n</user_query>
 * so the envelope has to come off or a handoff brief would quote the wrapper
 * instead of what the user asked.
 */
function unwrapUserQuery(text: string): string {
  const match = /<user_query>\s*([\s\S]*?)\s*<\/user_query>/.exec(text)
  if (match) return match[1].trim()
  // Strip a leading timestamp tag even when no query wrapper is present.
  return text.replace(/<timestamp>[\s\S]*?<\/timestamp>\s*/, '').trim()
}

/**
 * Recover the workspace path for a chat.
 *
 * The directory encoding is lossy — every separator became '-' — so it cannot be
 * reversed. The CLI does record the real path, but in the sqlite store's sibling
 * `meta.json` under the home directory rather than next to the transcript
 * (`repo.json` there holds only an id). That location is home-anchored regardless
 * of CURSOR_DATA_DIR, so this is a lookup by chat id across the chats tree.
 */
function cwdFromTranscriptPath(file: string): string | null {
  const chatId = path.basename(file, '.jsonl')
  const chatsRoot = path.join(os.homedir(), '.cursor', 'chats')
  let workspaceDirs: string[]
  try {
    workspaceDirs = fs.readdirSync(chatsRoot)
  } catch {
    return null
  }
  for (const workspaceDir of workspaceDirs) {
    const metaPath = path.join(chatsRoot, workspaceDir, chatId, 'meta.json')
    try {
      const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as { cwd?: string }
      if (typeof parsed.cwd === 'string' && parsed.cwd) return parsed.cwd
    } catch {
      // Not this workspace; keep looking.
    }
  }
  return null
}
