import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { startHerdControlServer, type HerdControlHandle } from './herd-control-server'
import { makeSession } from '../../shared/session-fixture'
import type { Session } from '../../shared/types'

const silentLog = { info: () => {}, warn: () => {} }

class FakePtyManager {
  alive = new Set<string>()
  deliver = true
  calls: Array<{ id: string; text: string }> = []
  isAlive(id: string): boolean {
    return this.alive.has(id)
  }
  submitText(id: string, text: string): boolean {
    this.calls.push({ id, text })
    return this.deliver
  }
}

/**
 * The server only consumes sessionStore.getAll(), so a fake satisfies the
 * contract and keeps this test free of the native better-sqlite3 dependency.
 */
class FakeSessionStore {
  private rows: Session[] = []
  add(overrides: Partial<Session> & { id: string }): Session {
    const row: Session = {
      ...makeSession(overrides)
    }
    this.rows.push(row)
    return row
  }
  getAll(): Session[] {
    return this.rows
  }
}

interface Reply {
  status: number
  body: {
    sessions?: Array<Session & { isAlive: boolean }>
    candidates?: Array<{ id: string; name: string | null; cwd: string }>
    ok?: boolean
    id?: string
    name?: string | null
    error?: string
  } | null
}

function request(
  socketPath: string,
  method: string,
  urlPath: string,
  body?: unknown
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body)
    const req = http.request(
      {
        socketPath,
        path: urlPath,
        method,
        headers: payload
          ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) }
          : {}
      },
      (res) => {
        let data = ''
        res.on('data', (c) => (data += c))
        res.on('end', () =>
          resolve({ status: res.statusCode || 0, body: data ? JSON.parse(data) : null })
        )
      }
    )
    req.on('error', reject)
    if (payload) req.write(payload)
    req.end()
  })
}

describe('herd control server', () => {
  let handle: HerdControlHandle
  let pty: FakePtyManager
  let store: FakeSessionStore
  let socketPath: string

  beforeEach(async () => {
    pty = new FakePtyManager()
    store = new FakeSessionStore()
    socketPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'herd-test-')), 'control.sock')
    handle = await startHerdControlServer({
      ptyManager: pty,
      sessionStore: store,
      log: silentLog,
      socketPath
    })
  })

  afterEach(() => {
    handle.close()
  })

  it('GET /sessions returns sessions with isAlive', async () => {
    store.add({ id: 'a' })
    pty.alive.add('a')
    const res = await request(socketPath, 'GET', '/sessions')
    expect(res.status).toBe(200)
    expect(res.body?.sessions).toHaveLength(1)
    expect(res.body?.sessions?.[0]).toMatchObject({ id: 'a', isAlive: true })
  })

  it('POST input by id delivers the prompt and returns 200', async () => {
    store.add({ id: 'a' })
    pty.alive.add('a')
    const res = await request(socketPath, 'POST', '/sessions/a/input', { prompt: 'hello' })
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ ok: true, id: 'a' })
    expect(pty.calls).toEqual([{ id: 'a', text: 'hello' }])
  })

  it('POST input resolves by name', async () => {
    store.add({ id: 'a', name: 'benchmarker' })
    const res = await request(socketPath, 'POST', '/sessions/benchmarker/input', { prompt: 'go' })
    expect(res.status).toBe(200)
    expect(pty.calls[0].id).toBe('a')
  })

  it('ambiguous name returns 409 with candidates', async () => {
    store.add({ id: 'a', name: 'dup' })
    store.add({ id: 'b', name: 'dup' })
    const res = await request(socketPath, 'POST', '/sessions/dup/input', { prompt: 'x' })
    expect(res.status).toBe(409)
    expect(res.body?.candidates?.map((c) => c.id).sort()).toEqual(['a', 'b'])
    expect(pty.calls).toHaveLength(0)
  })

  it('unknown target returns 404', async () => {
    const res = await request(socketPath, 'POST', '/sessions/missing/input', { prompt: 'x' })
    expect(res.status).toBe(404)
  })

  it('resolved but not-live target returns 503', async () => {
    store.add({ id: 'a' })
    pty.deliver = false
    const res = await request(socketPath, 'POST', '/sessions/a/input', { prompt: 'x' })
    expect(res.status).toBe(503)
  })

  it('missing prompt returns 400', async () => {
    store.add({ id: 'a' })
    const res = await request(socketPath, 'POST', '/sessions/a/input', { notprompt: 1 })
    expect(res.status).toBe(400)
  })

  it('unknown route returns 404', async () => {
    const res = await request(socketPath, 'GET', '/nope')
    expect(res.status).toBe(404)
  })

  it('close() unlinks the socket file', async () => {
    expect(fs.existsSync(socketPath)).toBe(true)
    handle.close()
    // give the event loop a tick to run server.close + unlink
    await new Promise((r) => setTimeout(r, 50))
    expect(fs.existsSync(socketPath)).toBe(false)
    // re-open for afterEach idempotency
    handle = await startHerdControlServer({
      ptyManager: pty,
      sessionStore: store,
      log: silentLog,
      socketPath
    })
  })
})
