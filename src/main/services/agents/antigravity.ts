import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'
import type { AgentProfile, NormalizedTranscript, ProfileAuthStatus } from '../../../shared/agents'
import type {
  AgentAdapter,
  LaunchOptions,
  LaunchSpec,
  TranscriptMeta,
  TranscriptSnapshot
} from './types'
import { findExecutable, oneLine, readJsonl, readJsonlHead } from './shared'

/** The CLI has no setting that relocates this, so every profile shares it. */
const BRAIN_ROOT = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain')

/** Transcript location inside a conversation's brain directory. */
const TRANSCRIPT_SUFFIX = '.system_generated/logs/transcript.jsonl'

function transcriptPath(agentSessionId: string): string {
  return path.join(BRAIN_ROOT, agentSessionId, TRANSCRIPT_SUFFIX)
}

function conversationIdFromFile(file: string): string {
  return path.basename(path.resolve(file, '../../..'))
}

/** Reads the workspace from the CLI's summaries database, which sits beside brain/. */
function cwdFromFile(file: string): string | null {
  const dbPath = path.resolve(file, '../../../../..', 'conversation_summaries.db')
  if (!fs.existsSync(dbPath)) return null
  let db: Database.Database | null = null
  try {
    db = new Database(dbPath, { readonly: true, fileMustExist: true })
    const row = db
      .prepare('SELECT workspace_uris FROM conversation_summaries WHERE conversation_id = ?')
      .get(conversationIdFromFile(file)) as { workspace_uris?: string } | undefined
    const uris = JSON.parse(row?.workspace_uris ?? '[]') as unknown[]
    const first = uris.find((uri) => typeof uri === 'string' && uri.startsWith('file://'))
    return typeof first === 'string' ? fileURLToPath(first) : null
  } catch {
    return null
  } finally {
    db?.close()
  }
}

/** Unwraps `<USER_REQUEST>…</USER_REQUEST>`, dropping the metadata blocks that follow it. */
function userRequest(content: unknown): string | null {
  if (typeof content !== 'string') return null
  const match = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/.exec(content)
  return (match ? match[1] : content).trim() || null
}

function apiKey(profile: AgentProfile): string | undefined {
  return profile.apiKeyEnv ? process.env[profile.apiKeyEnv] : undefined
}

/** Antigravity CLI (`agy`) adapter. Sign-in lives in the OS keychain, one per machine. */
export const antigravityAdapter: AgentAdapter = {
  kind: 'antigravity',
  displayName: 'Antigravity',
  installHint: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
  supportsPreassignedSessionId: false,
  defaultModels: [],
  readyFloorMs: 5000,

  resolveBinary() {
    return findExecutable('agy')
  },

  buildLaunch(options: LaunchOptions): LaunchSpec {
    const args: string[] = []
    if (options.resumeSessionId) args.push('--conversation', options.resumeSessionId)
    if (options.dangerousMode) args.push('--dangerously-skip-permissions')
    if (options.model) args.push('--model', options.model)

    const env: Record<string, string | undefined> = {}
    const key = apiKey(options.profile)
    if (key) {
      env.GEMINI_API_KEY = key
      args.push('--settings', JSON.stringify({ modelProvider: 'gemini' }))
    }
    return { command: antigravityAdapter.resolveBinary() ?? 'agy', args, env }
  },

  buildLoginLaunch(): LaunchSpec {
    return { command: antigravityAdapter.resolveBinary() ?? 'agy', args: [], env: {} }
  },

  authStatus(profile: AgentProfile): ProfileAuthStatus {
    return apiKey(profile) ? 'logged-in' : 'unknown'
  },

  identity(profile: AgentProfile): string | null {
    return apiKey(profile) ? `via $${profile.apiKeyEnv}` : null
  },

  transcriptRoot(): string {
    return BRAIN_ROOT
  },

  snapshotTranscripts(): TranscriptSnapshot {
    let ids: string[]
    try {
      ids = fs.readdirSync(BRAIN_ROOT)
    } catch {
      return new Set()
    }
    return new Set(
      ids
        .filter((id) => fs.existsSync(transcriptPath(id)))
        .map((id) => path.posix.join(id, TRANSCRIPT_SUFFIX))
    )
  },

  findTranscript(_profile: AgentProfile, agentSessionId: string): string | null {
    const file = transcriptPath(agentSessionId)
    return fs.existsSync(file) ? file : null
  },

  sessionIdFromTranscriptPath(relPath: string): string | null {
    const [id, ...rest] = relPath.split('/')
    return rest.join('/') === TRANSCRIPT_SUFFIX ? id : null
  },

  readTranscript(file: string): NormalizedTranscript {
    const result: NormalizedTranscript = {
      agentSessionId: conversationIdFromFile(file),
      cwd: cwdFromFile(file),
      messages: [],
      filesTouched: []
    }
    const files = new Set<string>()

    readJsonl(file, (obj) => {
      const ts = typeof obj.created_at === 'string' ? obj.created_at : undefined
      if (obj.type === 'USER_INPUT') {
        const text = userRequest(obj.content)
        if (text) result.messages.push({ role: 'user', text, ts })
        return
      }
      if (obj.type !== 'PLANNER_RESPONSE') return
      for (const call of Array.isArray(obj.tool_calls) ? obj.tool_calls : []) {
        const filePath = decodeArg((call as { args?: { Path?: unknown } })?.args?.Path)
        if (filePath) files.add(filePath)
      }
      if (typeof obj.content === 'string' && obj.content.trim()) {
        result.messages.push({ role: 'assistant', text: obj.content, ts })
      }
    })

    result.filesTouched = [...files]
    return result
  },

  readTranscriptMeta(file: string): TranscriptMeta {
    const meta: TranscriptMeta = { cwd: cwdFromFile(file), firstUserMessage: null }
    readJsonlHead(file, (obj) => {
      if (meta.firstUserMessage || obj.type !== 'USER_INPUT') return
      const text = userRequest(obj.content)
      if (text) meta.firstUserMessage = oneLine(text)
    })
    return meta
  }
}

/** Tool-call arguments are stored JSON-encoded, so a path arrives wrapped in quotes. */
function decodeArg(value: unknown): string | null {
  if (typeof value !== 'string') return null
  try {
    const decoded: unknown = JSON.parse(value)
    return typeof decoded === 'string' ? decoded : null
  } catch {
    return value
  }
}
