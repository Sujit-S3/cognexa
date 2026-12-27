import { defineConfig } from 'drizzle-kit'

// Schema -> SQL generation only. Migrations are applied by the committed runner in
// src/operations/migrate.ts (checksummed, one transaction per file), which is what the
// hosted image and CI execute — drizzle-kit itself is a dev-time tool and is not shipped.
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  out: './drizzle',
})
