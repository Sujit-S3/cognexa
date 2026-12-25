import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    exclude: ['dist/**', 'node_modules/**'],
    env: {
      NODE_ENV: 'test',
      APP_ENV: 'test',
      MONGODB_ATLAS_URI: 'mongodb://127.0.0.1:27019/cognexa-test',
      SECRET_KEY: 'test-secret-key-that-is-at-least-32-characters-long',
    },
    clearMocks: true,
    restoreMocks: true,
    // CI uses a disposable replica set; local tests share one mongod (see globalSetup.ts).
    globalSetup: ['./src/__tests__/globalSetup.ts'],
    // mongodb-memory-server may download a mongod binary on first use locally.
    hookTimeout: 60_000,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary', 'html'],
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.d.ts', 'src/__tests__/**'],
    },
  },
})
