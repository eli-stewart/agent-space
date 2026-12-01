import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import type { AgentKind, NormalizedTranscript } from '../../shared/agents'
import { AGENT_LABELS } from '../../shared/agents'
import { oneLine, truncate } from './agents/shared'
import { log } from './logger'

export interface HandoffSource {
  agentKind: AgentKind
  model: string | null
  cwd: string
  name: string | null
  transcript: NormalizedTranscript | null
  /** Set when no transcript file could be located at all. */
  missingReason?: string
}

export interface HandoffLimits {
  /** Number of trailing messages to carry over. */
  maxMessages: number
  /** Per-message character cap. */
  maxCharsPerMessage: number
  /** Total file size cap. */
  maxTotalChars: number
}

export const DEFAULT_LIMITS: HandoffLimits = {
  maxMessages: 12,
  maxCharsPerMessage: 1500,
  maxTotalChars: 40_000
}

export interface HandoffBrief {
  markdown: string
  /** Human-readable note when the brief is degraded, for surfacing in the UI. */
  warning: string | null
}

/**
 * Render a handoff brief: what the previous agent was doing, and the instruction
 * to continue it.
 *
 * This is deliberately a *semantic* handoff, not a state transfer. No agent can
 * import another's conversation — the transcript formats and tool schemas differ
 * and none has an import API. What transfers is the task, the recent exchange,
 * and the files in play. The brief says so explicitly so the receiving agent
 * doesn't act as though it has the full history.
 */
export function buildHandoffBrief(
  source: HandoffSource,
  limits: HandoffLimits = DEFAULT_LIMITS
): HandoffBrief {
  const sourceLabel = AGENT_LABELS[source.agentKind]
  const lines: string[] = []
  let warning: string | null = null

  lines.push(`# Handoff brief from ${sourceLabel}`)
  lines.push('')
  lines.push(
    `You are picking up work a **${sourceLabel}** session was doing in this repository. ` +
      `This brief is a summary, not that session's actual conversation state — its tool ` +
      `history and internal context did not carry over. Treat the exchange below as ` +
      `reported context, verify anything load-bearing against the current files, and ` +
      `continue the work. Do not start over.`
  )
  lines.push('')
  lines.push('## Where things stand')
  lines.push('')
  lines.push(`- Source agent: ${sourceLabel}${source.model ? ` (model: ${source.model})` : ''}`)
  lines.push(`- Working directory: \`${source.cwd}\``)
  if (source.name) lines.push(`- Session name: ${source.name}`)
  const git = gitContext(source.cwd)
  if (git.branch) lines.push(`- Git branch: \`${git.branch}\``)
  if (git.dirtyCount > 0) lines.push(`- Uncommitted changes: ${git.dirtyCount} file(s)`)
  lines.push('')

  const transcript = source.transcript

  if (!transcript) {
    warning =
      source.missingReason ??
      'No transcript was found for the source session, so no history could be carried over.'
    lines.push('## History')
    lines.push('')
    lines.push(`> ${warning}`)
    lines.push('')
    lines.push('Ask the user what they were working on before making changes.')
    return { markdown: lines.join('\n'), warning }
  }

  if (transcript.unreadableReason) {
    warning = transcript.unreadableReason
  }

  const messages = transcript.messages
  const firstUser = messages.find((m) => m.role === 'user')
  if (firstUser) {
    lines.push('## Original request')
    lines.push('')
    lines.push(quote(truncate(firstUser.text.trim(), limits.maxCharsPerMessage)))
    lines.push('')
  }

  if (transcript.filesTouched.length) {
    lines.push('## Files the previous session touched')
    lines.push('')
    for (const file of transcript.filesTouched.slice(0, 40)) {
      lines.push(`- \`${file}\``)
    }
    if (transcript.filesTouched.length > 40) {
      lines.push(`- …and ${transcript.filesTouched.length - 40} more`)
    }
    lines.push('')
  }

  // The trailing window is what matters for "where we left off". Skip the first
  // user message if it's already quoted above and would otherwise repeat.
  const tail = messages.slice(-limits.maxMessages)
  if (tail.length) {
    lines.push(`## Recent exchange (last ${tail.length} message(s), oldest first)`)
    lines.push('')
    for (const message of tail) {
      const who = message.role === 'user' ? 'User' : sourceLabel
      lines.push(`### ${who}${message.ts ? ` · ${message.ts}` : ''}`)
      lines.push('')
      lines.push(truncate(message.text.trim(), limits.maxCharsPerMessage))
      lines.push('')
    }
  } else if (!warning) {
    warning = 'The source transcript contained no readable messages.'
    lines.push('## History')
    lines.push('')
    lines.push(`> ${warning}`)
    lines.push('')
  }

  if (transcript.unreadableReason) {
    lines.push('## Note')
    lines.push('')
    lines.push(`> ${transcript.unreadableReason}`)
    lines.push('')
  }

  lines.push('## Continue from here')
  lines.push('')
  lines.push(
    '1. Read the files listed above to establish the real current state.\n' +
      '2. Work out what the next step is from the recent exchange.\n' +
      '3. Say in one line what you understand the task to be, then carry on with it.'
  )
  lines.push('')

  let markdown = lines.join('\n')
  if (markdown.length > limits.maxTotalChars) {
    markdown = `${markdown.slice(0, limits.maxTotalChars)}\n\n…[brief truncated to ${limits.maxTotalChars} chars]\n`
  }
  return { markdown, warning }
}

/** Persist a brief and return its absolute path. */
export function writeHandoffBrief(dir: string, sessionId: string, markdown: string): string {
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, `${sessionId}.md`)
  fs.writeFileSync(file, markdown, 'utf-8')
  log.info('Handoff brief written', { file, bytes: markdown.length })
  return file
}

/**
 * The prompt injected into the receiving agent. Points at the file rather than
 * pasting the digest: it dodges TUI paste-size limits, keeps the brief
 * inspectable afterwards, and gives the agent something it can re-read.
 */
export function handoffPrompt(briefPath: string, sourceKind: AgentKind): string {
  return (
    `Read ${briefPath} — it is a handoff brief from a previous ` +
    `${AGENT_LABELS[sourceKind]} session working in this repository. Read it, then ` +
    `continue that work. Do not start over.`
  )
}

/** Suffix a forked session's name so the sidebar shows where it came from. */
export function forkedName(sourceName: string | null, targetKind: AgentKind): string {
  const base = sourceName ? oneLine(sourceName).slice(0, 60) : 'Handoff'
  return `${base} ↪${targetKind}`
}

function quote(text: string): string {
  return text
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n')
}

function gitContext(cwd: string): { branch: string | null; dirtyCount: number } {
  const run = (args: string[]): string | null => {
    try {
      return execFileSync('git', ['-C', cwd, ...args], {
        encoding: 'utf-8',
        timeout: 3000,
        stdio: ['ignore', 'pipe', 'ignore']
      }).trim()
    } catch {
      return null
    }
  }
  const branch = run(['branch', '--show-current'])
  const status = run(['status', '--porcelain'])
  return {
    branch: branch || null,
    dirtyCount: status ? status.split('\n').filter(Boolean).length : 0
  }
}
