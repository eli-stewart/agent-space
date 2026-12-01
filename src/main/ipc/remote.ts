import { ipcMain } from 'electron'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { log } from '../services/logger'

const execFileAsync = promisify(execFile)

/** Directory under the remote home that holds the repo clones. */
const REMOTE_REPOS_DIR = process.env.AGENTSPACE_REMOTE_REPOS_DIR || 'repos'

/** `user@host` or a bare host/alias. Rejects anything ssh could read as an option. */
const SSH_HOST = /^[A-Za-z0-9_][A-Za-z0-9_.-]*(@[A-Za-z0-9_][A-Za-z0-9_.-]*)?$/

interface RemoteReposResult {
  reposDir: string
  repos: string[]
  error: string | null
}

export function registerRemoteIpc(): void {
  // List the repo directories on the box so the renderer can offer a picker.
  ipcMain.handle('remote:listRepos', async (_event, host: string): Promise<RemoteReposResult> => {
    if (!SSH_HOST.test(host)) {
      return { reposDir: REMOTE_REPOS_DIR, repos: [], error: 'Enter a host as user@host' }
    }
    try {
      const { stdout } = await execFileAsync(
        'ssh',
        ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', host, `ls -1 ~/${REMOTE_REPOS_DIR}`],
        { timeout: 15_000 }
      )
      const repos = stdout
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean)
      log.info('remote:listRepos ok', { host, count: repos.length })
      return { reposDir: REMOTE_REPOS_DIR, repos, error: null }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      log.warn('remote:listRepos failed', { host, message })
      return { reposDir: REMOTE_REPOS_DIR, repos: [], error: message }
    }
  })
}
