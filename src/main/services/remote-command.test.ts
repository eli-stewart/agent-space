import { describe, it, expect } from 'vitest'
import { buildRemoteSshArgs, remoteTmuxName } from './remote-command'

describe('remoteTmuxName', () => {
  it('derives a stable tmux name from the first 8 chars of the session id', () => {
    expect(remoteTmuxName('abcdef12-3456-7890-abcd-ef1234567890')).toBe('herd-abcdef12')
  })
})

describe('buildRemoteSshArgs', () => {
  const HOST = 'dev@box.example'
  const SID = 'abcdef12-3456-7890-abcd-ef1234567890'
  const claude = { command: 'claude', args: [] as string[] }

  it('produces ssh -t <host> <remote command>', () => {
    const args = buildRemoteSshArgs(HOST, SID, '~/repos/platform', claude)
    expect(args[0]).toBe('-t')
    expect(args[1]).toBe(HOST)
    expect(args).toHaveLength(3)
  })

  it('attaches-or-creates a stable tmux session inside a login shell', () => {
    const remote = buildRemoteSshArgs(HOST, SID, '~/repos/platform', claude)[2]
    expect(remote).toContain('tmux new-session -A -s herd-abcdef12')
    expect(remote).toContain('bash -lc')
    expect(remote).toContain('exec claude')
  })

  it('translates a leading ~/ to $HOME so it expands inside the double-quoted region', () => {
    const remote = buildRemoteSshArgs(HOST, SID, '~/repos/platform', claude)[2]
    expect(remote).toContain('cd $HOME/repos/platform')
    expect(remote).not.toContain('cd ~/repos/platform')
  })

  it('forwards agent flags', () => {
    const remote = buildRemoteSshArgs(HOST, SID, '~/repos/x', {
      command: 'claude',
      args: ['--dangerously-skip-permissions']
    })[2]
    expect(remote).toContain('exec claude --dangerously-skip-permissions')
  })

  it('runs a non-claude agent by its bare remote command name', () => {
    const remote = buildRemoteSshArgs(HOST, SID, '~/repos/x', {
      command: 'codex',
      args: ['-m', 'gpt-5.1-codex']
    })[2]
    expect(remote).toContain('exec codex -m gpt-5.1-codex')
  })

  it('prefixes env assignments with env when provided', () => {
    const remote = buildRemoteSshArgs(HOST, SID, '~/repos/x', {
      command: 'codex',
      args: [],
      env: { CODEX_HOME: '/home/dev/.codex' }
    })[2]
    expect(remote).toContain('exec env CODEX_HOME=/home/dev/.codex codex')
  })

  it('drops empty and undefined env values instead of emitting bare assignments', () => {
    const remote = buildRemoteSshArgs(HOST, SID, '~/repos/x', {
      command: 'claude',
      args: [],
      env: { CLAUDECODE: undefined, EMPTY: '' }
    })[2]
    expect(remote).not.toContain('env')
    expect(remote).toContain('exec claude')
  })

  it('sanitizes characters that would break or inject into the remote shell', () => {
    const remote = buildRemoteSshArgs(
      HOST,
      SID,
      '~/repos/x; rm -rf / `id` $(whoami) | tee',
      claude
    )[2]
    // Separators / substitution from the path must not survive. (&& is part of
    // our own cd && exec template, so it is expected and not checked here.)
    for (const meta of [';', '|', '`', '(', ')']) {
      expect(remote).not.toContain(meta)
    }
  })

  it('sanitizes injection attempts inside env values', () => {
    const remote = buildRemoteSshArgs(HOST, SID, '~/x', {
      command: 'codex',
      args: [],
      env: { CODEX_HOME: '/tmp; rm -rf /' }
    })[2]
    expect(remote).not.toContain(';')
    expect(remote).toContain('CODEX_HOME=/tmprm-rf/')
  })
})
