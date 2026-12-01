import { execFile } from 'node:child_process'
import { allAdapters } from './agents'
import { log } from './logger'

const UPDATE_INTERVAL_MS = 6 * 60 * 60 * 1000
const UPDATE_TIMEOUT_MS = 5 * 60 * 1000

type RunUpdate = (binary: string) => Promise<void>

/** Every supported CLI updates itself with `<binary> update`. */
const runUpdate: RunUpdate = (binary) =>
  new Promise((resolve, reject) => {
    execFile(binary, ['update'], { timeout: UPDATE_TIMEOUT_MS }, (error) =>
      error ? reject(error) : resolve()
    )
  })

/** Updates every installed agent CLI in the background, at launch and every few hours. */
export class AgentUpdater {
  private timer: ReturnType<typeof setInterval> | null = null

  constructor(private run: RunUpdate = runUpdate) {}

  start(): void {
    void this.updateAll()
    this.timer = setInterval(() => void this.updateAll(), UPDATE_INTERVAL_MS)
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
  }

  async updateAll(): Promise<void> {
    for (const adapter of allAdapters()) {
      const binary = adapter.resolveBinary()
      if (!binary) continue
      try {
        await this.run(binary)
        log.info('Agent CLI update ran', { kind: adapter.kind, binary })
      } catch (error) {
        log.warn('Agent CLI update failed', { kind: adapter.kind, error: String(error) })
      }
    }
  }
}
