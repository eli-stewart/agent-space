import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './e2e',
  timeout: 30000,
  retries: 0,
  // Run serially because all Electron instances share a single SQLite database.
  // Parallel workers would cause cleanup in one test to delete another test's sessions.
  workers: 1,
  use: {
    trace: 'on-first-retry'
  }
})
