import Anthropic from '@anthropic-ai/sdk'
import type { SessionStore } from './session-store'

export interface AnthropicClient {
  messages: {
    create(params: {
      model: string
      max_tokens: number
      messages: Array<{ role: 'user' | 'assistant'; content: string }>
    }): Promise<{
      content: Array<{ type: string; text?: string }>
    }>
  }
}

export class AutoNamer {
  private client: AnthropicClient | null
  private namedSessions = new Set<string>()
  private outputAccumulator = new Map<string, string>()

  constructor(
    private sessionStore: SessionStore,
    private onNameGenerated: (sessionId: string, name: string) => void,
    client?: AnthropicClient | null
  ) {
    if (client !== undefined) {
      this.client = client
    } else {
      const apiKey = process.env.ANTHROPIC_API_KEY
      this.client = apiKey ? new Anthropic({ apiKey }) : null
      if (!this.client) {
        console.log('ANTHROPIC_API_KEY not set — auto-naming disabled')
      }
    }
  }

  onOutput(sessionId: string, data: string): void {
    if (!this.client) return
    if (this.namedSessions.has(sessionId)) return

    const accumulated = (this.outputAccumulator.get(sessionId) ?? '') + data
    this.outputAccumulator.set(sessionId, accumulated)

    if (accumulated.length > 2000) {
      this.generateName(sessionId, accumulated.slice(0, 500))
    }
  }

  private async generateName(sessionId: string, snippet: string): Promise<void> {
    if (!this.client) return
    this.namedSessions.add(sessionId) // Mark immediately to prevent double-trigger
    this.outputAccumulator.delete(sessionId)

    try {
      const response = await this.client.messages.create({
        model: 'claude-haiku-4-5-20251001',
        max_tokens: 20,
        messages: [
          {
            role: 'user',
            content: `Generate a 4-6 word name for this coding session. Reply with ONLY the name, no quotes.\n\n${snippet}`
          }
        ]
      })
      const name =
        response.content[0].type === 'text' ? (response.content[0].text?.trim() ?? null) : null

      if (name) {
        this.sessionStore.update(sessionId, { name })
        this.onNameGenerated(sessionId, name)
      }
    } catch (err) {
      console.warn('Auto-naming failed:', err)
      // Don't un-mark — we don't want to retry on every output chunk
    }
  }
}
