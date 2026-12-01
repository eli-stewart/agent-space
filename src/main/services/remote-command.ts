/**
 * Pure helpers for building the SSH command that runs an agent CLI on a remote
 * box inside a persistent tmux session. Kept free of native deps (node-pty) so
 * the quoting logic is unit-testable in isolation.
 */

/**
 * Strip anything outside a conservative path/flag charset. The interpolated
 * values (a repo dir name, the agent's own flags, env assignments) come from us,
 * not free user input, but sanitizing keeps a stray character from breaking the
 * remote shell command or injecting into it.
 *
 * `=` is permitted so `env VAR=value` prefixes survive, and `~` must be kept
 * because the leading-`~`-to-`$HOME` rewrite happens after sanitizing. Shell
 * metacharacters ($ excepted for $HOME expansion) still do not survive. Spaces
 * are dropped: tokens are sanitized individually and joined by us, so a space
 * inside one could only ever split it into two arguments.
 */
export function sanitizeRemoteToken(s: string): string {
  return s.replace(/[^A-Za-z0-9._/$~=,:@-]/g, '')
}

/** Stable tmux session name for a session, reachable via `tmux attach -t`. */
export function remoteTmuxName(sessionId: string): string {
  return `herd-${sessionId.slice(0, 8)}`
}

export interface RemoteCommandSpec {
  /** Bare command name to run on the box (e.g. 'claude', 'codex'). */
  command: string
  args: string[]
  /** Env assignments applied to the remote process only. */
  env?: Record<string, string | undefined>
}

/**
 * Build `ssh -t <host> <remote-command>` args that launch (or reattach to) a
 * persistent tmux session running an agent CLI on the box. `tmux new-session -A`
 * attaches to an existing session of the same name or creates one, so closing
 * and reopening the window reattaches to the same live process. The inner login
 * shell (`bash -lc`) ensures the box's PATH and auth env are loaded, matching how
 * sessions are started over plain SSH.
 *
 * The command name is passed bare (not the locally-resolved absolute path) —
 * local install locations mean nothing on the remote box.
 *
 * Quoting note: the remote command is parsed once by the box's login shell.
 * `$HOME` sits inside the outer double-quotes so it expands there; the inner
 * single-quotes are literal at that layer and pass through to `bash -lc`.
 */
export function buildRemoteSshArgs(
  host: string,
  sessionId: string,
  remoteCwd: string,
  spec: RemoteCommandSpec
): string[] {
  const tmuxName = remoteTmuxName(sessionId)
  const envPrefix = Object.entries(spec.env ?? {})
    .filter(([, value]) => value !== undefined && value !== '')
    .map(([key, value]) => `${sanitizeRemoteToken(key)}=${sanitizeRemoteToken(String(value))}`)
  const parts = [
    ...(envPrefix.length ? ['env', ...envPrefix] : []),
    sanitizeRemoteToken(spec.command),
    ...spec.args.map(sanitizeRemoteToken)
  ]
  const agentCmd = parts.join(' ')
  // Display paths use ~/...; translate to $HOME so it expands inside the
  // double-quoted region below (a literal ~ would not).
  const cwd = sanitizeRemoteToken(remoteCwd).replace(/^~\//, '$HOME/')
  const inner = `cd ${cwd} && exec ${agentCmd}`
  const remote = `tmux new-session -A -s ${tmuxName} "bash -lc '${inner}'"`
  return ['-t', host, remote]
}
