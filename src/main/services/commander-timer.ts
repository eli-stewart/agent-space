import { log } from './logger'

export type CommanderMode = 'off' | 'deep' | 'commander'

const DEEP_DURATION = 90 * 60 // 90 minutes in seconds
const COMMANDER_DURATION = 15 * 60 // 15 minutes in seconds

export class CommanderTimer {
  private mode: CommanderMode = 'off'
  private endTimestamp: number | null = null
  private interval: ReturnType<typeof setInterval> | null = null
  private onTick: (mode: CommanderMode, remaining: number) => void

  constructor(onTick: (mode: CommanderMode, remaining: number) => void) {
    this.onTick = onTick
  }

  start(mode: 'deep' | 'commander'): void {
    this.mode = mode
    const duration = mode === 'deep' ? DEEP_DURATION : COMMANDER_DURATION
    this.endTimestamp = Date.now() + duration * 1000
    log.info('Commander timer started', { mode, durationSeconds: duration })

    if (!this.interval) {
      this.interval = setInterval(() => this.tick(), 1000)
    }

    // Emit initial tick immediately
    this.tick()
  }

  stop(): void {
    if (this.interval) {
      clearInterval(this.interval)
      this.interval = null
    }
    this.mode = 'off'
    this.endTimestamp = null
    log.info('Commander timer stopped')
    this.onTick('off', 0)
  }

  toggle(): void {
    switch (this.mode) {
      case 'off':
        this.start('deep')
        break
      case 'deep':
        this.start('commander')
        break
      case 'commander':
        this.start('deep')
        break
    }
  }

  getState(): { mode: CommanderMode; remaining: number } {
    if (this.mode === 'off' || this.endTimestamp === null) {
      return { mode: this.mode, remaining: 0 }
    }
    const remaining = Math.max(0, Math.ceil((this.endTimestamp - Date.now()) / 1000))
    return { mode: this.mode, remaining }
  }

  private tick(): void {
    if (this.mode === 'off' || this.endTimestamp === null) {
      return
    }
    const remaining = Math.max(0, Math.ceil((this.endTimestamp - Date.now()) / 1000))
    this.onTick(this.mode, remaining)
  }

  destroy(): void {
    if (this.interval) {
      clearInterval(this.interval)
      this.interval = null
    }
    log.info('Commander timer destroyed')
  }
}
