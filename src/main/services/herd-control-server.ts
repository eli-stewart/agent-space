import http from 'node:http'
import net from 'node:net'
import fs from 'node:fs'
import path from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { PtyManager } from './pty-manager'
import type { SessionStore } from './session-store'
import { resolveTarget } from './herd-control-resolver'

export interface HerdControlLog {
  info: (message: string, context?: unknown) => void
  warn: (message: string, context?: unknown) => void
}

export interface HerdControlDeps {
  ptyManager: Pick<PtyManager, 'submitText' | 'isAlive'>
  sessionStore: Pick<SessionStore, 'getAll'>
  log: HerdControlLog
  socketPath: string
}

export interface HerdControlHandle {
  close: () => void
  socketPath: string
}

const MAX_BODY = 1_000_000 // 1MB cap on an injected prompt

/**
 * Local control server bridging external callers to ptyManager.submitText.
 *
 * Transport is a unix domain socket inside a 0700 directory: the filesystem
 * permission is the auth boundary for same-user IPC, which sidesteps the
 * browser/DNS-rebinding class of attacks against localhost TCP servers.
 * The only state-changing verb is submit_prompt (POST .../input); there is no
 * raw control-byte write path. Injecting into a session's PTY is code
 * execution as the user, so the surface is kept deliberately narrow.
 */
export async function startHerdControlServer(deps: HerdControlDeps): Promise<HerdControlHandle> {
  const { log, socketPath } = deps

  fs.mkdirSync(path.dirname(socketPath), { recursive: true, mode: 0o700 })

  const server = http.createServer((req, res) => handleRequest(req, res, deps))

  await bindWithStaleCleanup(server, socketPath, log)
  try {
    fs.chmodSync(socketPath, 0o600)
  } catch {
    // Best effort; the 0700 parent dir is the real boundary.
  }

  log.info('Herd control server listening', { socketPath })

  return {
    socketPath,
    close: () => {
      server.close()
      safeUnlink(socketPath)
    }
  }
}

function handleRequest(req: IncomingMessage, res: ServerResponse, deps: HerdControlDeps): void {
  const json = (code: number, body: unknown): void => {
    res.writeHead(code, { 'content-type': 'application/json' })
    res.end(JSON.stringify(body))
  }

  if (req.method === 'GET' && req.url === '/sessions') {
    const sessions = deps.sessionStore.getAll().map((s) => ({
      ...s,
      isAlive: deps.ptyManager.isAlive(s.id)
    }))
    return json(200, { sessions })
  }

  const match = req.method === 'POST' ? req.url?.match(/^\/sessions\/([^/]+)\/input$/) : null
  if (match) {
    const target = decodeURIComponent(match[1])
    readJsonBody(req, (err, body) => {
      if (err) return json(err === 'too_large' ? 413 : 400, { error: err })
      const prompt = (body as { prompt?: unknown })?.prompt
      if (typeof prompt !== 'string' || prompt.length === 0) {
        return json(400, { error: 'prompt (non-empty string) required' })
      }

      const result = resolveTarget(deps.sessionStore.getAll(), target)
      if (result.kind === 'not_found') {
        return json(404, { error: 'no session matches target', target })
      }
      if (result.kind === 'ambiguous') {
        return json(409, {
          error: 'ambiguous name; resolve by id',
          candidates: result.candidates.map((c) => ({
            id: c.id,
            name: c.name,
            cwd: c.cwd
          }))
        })
      }

      const delivered = deps.ptyManager.submitText(result.session.id, prompt)
      if (!delivered) {
        return json(503, { error: 'session not live', id: result.session.id })
      }
      deps.log.info('Herd inject', {
        id: result.session.id,
        name: result.session.name,
        bytes: prompt.length
      })
      return json(200, { ok: true, id: result.session.id, name: result.session.name })
    })
    return
  }

  return json(404, { error: 'not found' })
}

function readJsonBody(req: IncomingMessage, cb: (err: string | null, body: unknown) => void): void {
  const type = req.headers['content-type'] || ''
  if (!type.includes('application/json')) {
    cb('content-type must be application/json', null)
    req.resume() // drain
    return
  }
  let size = 0
  const chunks: Buffer[] = []
  let done = false
  const finish = (err: string | null, body: unknown): void => {
    if (done) return
    done = true
    cb(err, body)
  }
  req.on('data', (chunk: Buffer) => {
    size += chunk.length
    if (size > MAX_BODY) {
      finish('too_large', null)
      req.destroy()
      return
    }
    chunks.push(chunk)
  })
  req.on('end', () => {
    if (done) return
    try {
      finish(null, JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'))
    } catch {
      finish('invalid JSON body', null)
    }
  })
  req.on('error', () => finish('request error', null))
}

/**
 * Bind the server to a unix socket, cleaning up a stale socket file left by a
 * crashed instance. If a live instance already owns the socket, rethrow so the
 * caller can log-and-skip (the app still works without the endpoint).
 */
function bindWithStaleCleanup(
  server: http.Server,
  socketPath: string,
  log: HerdControlLog
): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (err: NodeJS.ErrnoException): void => {
      if (err.code !== 'EADDRINUSE') return reject(err)
      // Probe: is another instance actually listening?
      const probe = net.connect(socketPath)
      probe.on('connect', () => {
        probe.destroy()
        reject(new Error('herd control socket already owned by another instance'))
      })
      probe.on('error', () => {
        // Stale socket file; remove and retry once.
        log.warn('Removing stale herd control socket', { socketPath })
        safeUnlink(socketPath)
        server.once('error', reject)
        server.listen(socketPath, () => resolve())
      })
    }
    server.once('error', onError)
    server.listen(socketPath, () => resolve())
  })
}

function safeUnlink(socketPath: string): void {
  try {
    fs.unlinkSync(socketPath)
  } catch {
    // already gone
  }
}
