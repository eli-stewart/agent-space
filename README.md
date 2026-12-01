# Agent Space

Run [Claude Code](https://docs.anthropic.com/en/docs/claude-code), [Codex](https://developers.openai.com/codex/cli), [Cursor](https://cursor.com/docs/cli) and [Antigravity](https://antigravity.google/docs/cli/reference) sessions side by side in one window. Each session runs on the account and model you pick, and work can be handed off from one agent to another.

![Three agent sessions in the Agent Space grid](docs/screenshot.png)

Agent Space is a desktop wrapper around the agent CLIs you already have. It does not proxy or store credentials. Each CLI runs in a real terminal and signs in the way it always does.

## Features

- **Session grid.** Up to 10 live terminals in a grid that reflows as you open and close sessions. Zoom one, search all of them.
- **Four agents as peers.** Pick the agent, account and model per session.
- **Multiple accounts per agent.** Run two Claude logins at once and see which is which.
- **Cross-agent handoff.** Right-click a session, choose **Continue in**, and a new session opens in the same directory primed with a brief built from the original conversation.
- **Resume.** Reopen any past session and continue the same conversation.
- **Dangerous mode toggle.** ⚡ turns approval prompts off for a session, and the setting survives restarts.
- **CLI auto-update.** Installed agent CLIs are updated in the background at launch and every six hours.
- **Remote sessions.** Launch a session on another machine over SSH inside a persistent tmux session.
- **Control socket.** Other tools can list sessions and send prompts into them.

## Install

Requires macOS on Apple Silicon and at least one agent CLI. The app shows the install command for any that are missing.

1. Download the `.dmg` from the [latest release](https://github.com/eli-stewart/agent-space/releases/latest) and drag **Agent Space 3** to Applications.
2. The build is not notarized, so clear the quarantine flag once before the first launch:

   ```bash
   xattr -cr "/Applications/Agent Space 3.app"
   ```

3. Open the app, pick an agent, and click **New Session**.

### Agent CLIs

| Agent       | Install                                                        |
| ----------- | -------------------------------------------------------------- |
| Claude Code | `curl -fsSL https://claude.ai/install.sh \| bash`              |
| Codex       | `npm i -g @openai/codex`                                       |
| Cursor      | `curl https://cursor.com/install -fsS \| bash`                 |
| Antigravity | `curl -fsSL https://antigravity.google/cli/install.sh \| bash` |

## Build from source

Requires Node 22 or newer and Xcode command line tools.

```bash
git clone https://github.com/eli-stewart/agent-space.git
cd agent-space
npm install
npm run dev          # run in development
npm run build:mac    # package dist/Agent-Space-3-<version>.dmg
```

## Accounts

Open **Accounts** (the gear next to the model field) to add a second login for an agent. How fully accounts separate depends on the CLI:

| Agent       | Isolation       | Mechanism                                                                                                     |
| ----------- | --------------- | ------------------------------------------------------------------------------------------------------------- |
| Claude Code | Complete        | `CLAUDE_CONFIG_DIR`. Credentials, config and transcripts all move.                                            |
| Codex       | Complete        | `CODEX_HOME`. Credentials, config and rollouts all move.                                                      |
| Cursor      | Login is shared | The login lives in the keychain. Set a `CURSOR_API_KEY` env var name on an account to switch.                 |
| Antigravity | Login is shared | The login lives in the keychain. Set a `GEMINI_API_KEY` env var name on an account to use Gemini API billing. |

Only the name of the env var is saved. Key values are read from the environment at launch and never written to disk.

## Handoff

No agent can import another agent's conversation state. A handoff writes the original request, the recent exchange, the files touched and the git branch into a markdown brief, then starts the target agent pointed at it. The brief says that it is a summary.

If the target agent opens on a question, such as a directory trust prompt or a login, the brief is held back and a **Send brief** button appears once you have answered.

## Remote sessions

Click the cloud button, enter `user@host`, and pick a repo. The host needs key-based SSH access, `tmux`, the agent CLI, and your repos under `~/repos` (override with `AGENTSPACE_REMOTE_REPOS_DIR`). Closing the window leaves the remote session running, and reopening reattaches.

## Control socket

The app listens on a Unix socket at `~/Library/Application Support/Agent Space 3/herd-control.sock`.

```bash
SOCK="$HOME/Library/Application Support/Agent Space 3/herd-control.sock"

# List sessions
curl -s --unix-socket "$SOCK" http://localhost/sessions

# Send a prompt to a live session, by id or name
curl -s --unix-socket "$SOCK" -X POST http://localhost/sessions/<id-or-name>/input \
  -H 'content-type: application/json' -d '{"prompt":"run the tests"}'
```

## Configuration

| Variable                         | Effect                                                                          |
| -------------------------------- | ------------------------------------------------------------------------------- |
| `ANTHROPIC_API_KEY`              | Enables automatic session naming.                                               |
| `AGENTSPACE_AGENT_AUTO_UPDATE=0` | Turns off background CLI updates.                                               |
| `AGENTSPACE_REMOTE_REPOS_DIR`    | Directory under the remote home that holds repos. Default `repos`.              |
| `AGENTSPACE_PROFILE_ROOT`        | Where extra account directories are created. Default `~/.agent-space-profiles`. |
| `AGENTSPACE_LOG_DIR`             | Log directory. Default `~/Library/Logs/Agent Space 3`.                          |

## Development

```bash
npm test             # unit and component tests
npm run test:e2e     # Playwright tests against a mocked agent
npm run lint
npm run typecheck
```

The native modules are built for Electron on install. `npm test` runs under Node and needs `npm rebuild better-sqlite3` first. Run `npx electron-rebuild -f -w better-sqlite3,node-pty` to switch back before `npm run dev`.

An opt-in suite drives the real CLIs in isolated config and data directories:

```bash
AGENTSPACE_REAL_AGENTS=1 npx playwright test e2e/real-agents.spec.ts

# Also run the tests that make real model calls
AGENTSPACE_REAL_AGENTS=1 AGENTSPACE_REAL_PROMPTS=1 npx playwright test e2e/real-agents.spec.ts
```

## License

[MIT](LICENSE)
