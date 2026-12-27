import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    exclude: ['dist/**', 'node_modules/**'],
    env: {
      NODE_ENV: 'test',
      APP_ENV: 'test',
      DATABASE_URL: 'postgres://postgres:postgres@127.0.0.1:54329/cognexa_test',
      SECRET_KEY: 'test-secret-key-that-is-at-least-32-characters-long',
    },
    // Embedded PGlite instances are memory-heavy; cap workers so parallel
    // files cannot OOM small CI/dev machines. CI's real Postgres is lighter
    // per file but the cap costs little there.
    maxWorkers: 2,
    clearMocks: true,
    restoreMocks: true,
    // CI uses a disposable Postgres service; local tests use embedded PGlite (see globalSetup.ts).
    globalSetup: ['./src/__tests__/globalSetup.ts'],
    // First PGlite boot in a worker compiles the embedded Postgres WASM.
    hookTimeout: 60_000,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary', 'html'],
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.d.ts', 'src/__tests__/**'],
    },
  },
})
