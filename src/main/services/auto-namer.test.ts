import { describe, it, expect, vi, beforeEach } from 'vitest'
import { AutoNamer, type AnthropicClient } from './auto-namer'
import type { SessionStore } from './session-store'

function makeFakeClient(name: string = 'Refactoring Auth Module'): AnthropicClient {
  return {
    messages: {
      create: vi.fn().mockResolvedValue({
        content: [{ type: 'text', text: name }]
      })
    }
  }
}

function makeFakeStore(): SessionStore {
  return {
    update: vi.fn()
  } as unknown as SessionStore
}

describe('AutoNamer', () => {
  let store: ReturnType<typeof makeFakeStore>
  let onNameGenerated: (sessionId: string, name: string) => void

  beforeEach(() => {
    store = makeFakeStore()
    onNameGenerated = vi.fn<(sessionId: string, name: string) => void>()
  })

  it('skips when no API key (client is null)', () => {
    const namer = new AutoNamer(store, onNameGenerated, null)

    // Feed plenty of output — should never trigger naming
    namer.onOutput('sess-1', 'x'.repeat(3000))

    expect(store.update).not.toHaveBeenCalled()
    expect(onNameGenerated).not.toHaveBeenCalled()
  })

  it('accumulates output for a session without triggering under threshold', () => {
    const client = makeFakeClient()
    const namer = new AutoNamer(store, onNameGenerated, client)

    namer.onOutput('sess-1', 'x'.repeat(1000))

    expect(client.messages.create).not.toHaveBeenCalled()
  })

  it('triggers name generation when accumulated output > 2000 chars', async () => {
    const client = makeFakeClient('Fix Login Bug')
    const namer = new AutoNamer(store, onNameGenerated, client)

    namer.onOutput('sess-1', 'x'.repeat(2001))

    // Wait for the async generateName to resolve
    await vi.waitFor(() => {
      expect(client.messages.create).toHaveBeenCalledOnce()
    })

    expect(store.update).toHaveBeenCalledWith('sess-1', { name: 'Fix Login Bug' })
    expect(onNameGenerated).toHaveBeenCalledWith('sess-1', 'Fix Login Bug')
  })

  it('triggers when output crosses threshold across multiple chunks', async () => {
    const client = makeFakeClient('Streaming Data Pipeline')
    const namer = new AutoNamer(store, onNameGenerated, client)

    namer.onOutput('sess-1', 'a'.repeat(1000))
    expect(client.messages.create).not.toHaveBeenCalled()

    namer.onOutput('sess-1', 'b'.repeat(1001))

    await vi.waitFor(() => {
      expect(client.messages.create).toHaveBeenCalledOnce()
    })

    expect(onNameGenerated).toHaveBeenCalledWith('sess-1', 'Streaming Data Pipeline')
  })

  it('does not trigger twice for the same session', async () => {
    const client = makeFakeClient('First Name')
    const namer = new AutoNamer(store, onNameGenerated, client)

    namer.onOutput('sess-1', 'x'.repeat(2001))

    await vi.waitFor(() => {
      expect(client.messages.create).toHaveBeenCalledOnce()
    })

    // Send more output — should not trigger again
    namer.onOutput('sess-1', 'y'.repeat(3000))

    // Still only called once
    expect(client.messages.create).toHaveBeenCalledOnce()
  })

  it('handles API errors gracefully (does not throw)', async () => {
    const client: AnthropicClient = {
      messages: {
        create: vi.fn().mockRejectedValue(new Error('API rate limit'))
      }
    }
    const namer = new AutoNamer(store, onNameGenerated, client)

    // Should not throw
    namer.onOutput('sess-1', 'x'.repeat(2001))

    await vi.waitFor(() => {
      expect(client.messages.create).toHaveBeenCalledOnce()
    })

    expect(store.update).not.toHaveBeenCalled()
    expect(onNameGenerated).not.toHaveBeenCalled()

    // After error, should not retry
    namer.onOutput('sess-1', 'y'.repeat(3000))
    expect(client.messages.create).toHaveBeenCalledOnce()
  })

  it('calls onNameGenerated callback with session ID and name', async () => {
    const client = makeFakeClient('Database Migration Tool')
    const namer = new AutoNamer(store, onNameGenerated, client)

    namer.onOutput('sess-42', 'x'.repeat(2001))

    await vi.waitFor(() => {
      expect(onNameGenerated).toHaveBeenCalledWith('sess-42', 'Database Migration Tool')
    })
  })

  it('calls sessionStore.update with generated name', async () => {
    const client = makeFakeClient('React Component Refactor')
    const namer = new AutoNamer(store, onNameGenerated, client)

    namer.onOutput('sess-7', 'x'.repeat(2001))

    await vi.waitFor(() => {
      expect(store.update).toHaveBeenCalledWith('sess-7', { name: 'React Component Refactor' })
    })
  })

  it('sends only first 500 chars of accumulated output to the API', async () => {
    const client = makeFakeClient('Short Name')
    const namer = new AutoNamer(store, onNameGenerated, client)

    // Accumulate 2500 chars of output
    const output = 'a'.repeat(2500)
    namer.onOutput('sess-1', output)

    await vi.waitFor(() => {
      expect(client.messages.create).toHaveBeenCalledOnce()
    })

    const call = (client.messages.create as ReturnType<typeof vi.fn>).mock.calls[0][0]
    const content = call.messages[0].content as string
    // The snippet should be 500 chars, embedded in the prompt
    expect(content).toContain('a'.repeat(500))
    expect(content).not.toContain('a'.repeat(501))
  })

  it('names different sessions independently', async () => {
    const client: AnthropicClient = {
      messages: {
        create: vi
          .fn()
          .mockResolvedValueOnce({ content: [{ type: 'text', text: 'Name One' }] })
          .mockResolvedValueOnce({ content: [{ type: 'text', text: 'Name Two' }] })
      }
    }
    const namer = new AutoNamer(store, onNameGenerated, client)

    namer.onOutput('sess-1', 'x'.repeat(2001))
    namer.onOutput('sess-2', 'y'.repeat(2001))

    await vi.waitFor(() => {
      expect(client.messages.create).toHaveBeenCalledTimes(2)
    })

    expect(onNameGenerated).toHaveBeenCalledWith('sess-1', 'Name One')
    expect(onNameGenerated).toHaveBeenCalledWith('sess-2', 'Name Two')
  })

  it('does not call callback when API returns non-text content', async () => {
    const client: AnthropicClient = {
      messages: {
        create: vi.fn().mockResolvedValue({
          content: [{ type: 'tool_use', text: undefined }]
        })
      }
    }
    const namer = new AutoNamer(store, onNameGenerated, client)

    namer.onOutput('sess-1', 'x'.repeat(2001))

    await vi.waitFor(() => {
      expect(client.messages.create).toHaveBeenCalledOnce()
    })

    // Small delay to ensure callback would have been called if it was going to
    await new Promise((r) => setTimeout(r, 10))

    expect(store.update).not.toHaveBeenCalled()
    expect(onNameGenerated).not.toHaveBeenCalled()
  })
})
