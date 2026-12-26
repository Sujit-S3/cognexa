import { defineConfig, devices } from '@playwright/test'

const baseURL = 'http://127.0.0.1:4401'

export default defineConfig({
  testDir: './deployment-e2e',
  outputDir: './test-results',
  workers: 1,
  reporter: 'list',
  use: {
    baseURL,
    ...devices['Desktop Chrome'],
  },
})
