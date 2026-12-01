import { describe, it, expect, vi, afterEach } from 'vitest'
import { AgentUpdater } from './agent-updater'
import { antigravityAdapter, claudeAdapter, codexAdapter, cursorAdapter } from './agents'

afterEach(() => vi.restoreAllMocks())

describe('AgentUpdater', () => {
  it('updates each installed CLI and skips ones that are not installed', async () => {
    vi.spyOn(claudeAdapter, 'resolveBinary').mockReturnValue('/bin/claude')
    vi.spyOn(codexAdapter, 'resolveBinary').mockReturnValue('/bin/codex')
    vi.spyOn(cursorAdapter, 'resolveBinary').mockReturnValue(null)
    vi.spyOn(antigravityAdapter, 'resolveBinary').mockReturnValue(null)
    const run = vi.fn().mockResolvedValue(undefined)

    await new AgentUpdater(run).updateAll()

    expect(run.mock.calls.map(([binary]) => binary)).toEqual(['/bin/claude', '/bin/codex'])
  })

  it('keeps going when one CLI fails to update', async () => {
    vi.spyOn(claudeAdapter, 'resolveBinary').mockReturnValue('/bin/claude')
    vi.spyOn(codexAdapter, 'resolveBinary').mockReturnValue('/bin/codex')
    vi.spyOn(cursorAdapter, 'resolveBinary').mockReturnValue(null)
    vi.spyOn(antigravityAdapter, 'resolveBinary').mockReturnValue(null)
    const run = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined)

    await new AgentUpdater(run).updateAll()

    expect(run).toHaveBeenCalledTimes(2)
  })
})
