import { defineConfig } from 'vitest/config'
import os from 'node:os'
import path from 'node:path'

export default defineConfig({
  test: {
    environment: 'node', // Default; renderer tests use jsdom
    env: {
      AGENTSPACE_LOG_DIR: path.join(os.tmpdir(), 'agent-space-3-test-logs'),
      AGENTSPACE_PROFILE_ROOT: path.join(os.tmpdir(), 'agent-space-3-test-profiles')
    },
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx']
  }
})
