import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'

// Logical backup of the Cognexa Postgres database. On Neon, point-in-time restore is the
// primary safety net; this dump is the portable copy you control. Uses the direct URL when
// available (pg_dump should not go through the pooler). The connection string is passed via
// the environment to pg_dump's libpq handling, never printed.
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL
if (!url) throw new Error('DATABASE_URL (or DATABASE_DIRECT_URL) is required')

const requestedOutput = process.argv[2]
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const output = path.resolve(requestedOutput ?? `cognexa-backup-${stamp}.dump`)
fs.mkdirSync(path.dirname(output), { recursive: true })

const child = spawn('pg_dump', ['--format=custom', `--file=${output}`, url], {
  stdio: 'inherit',
})
const exitCode = await new Promise((resolve, reject) => {
  child.once('error', reject)
  child.once('exit', (code) => resolve(code ?? 1))
})
if (exitCode !== 0) process.exit(exitCode)

const digest = crypto.createHash('sha256').update(fs.readFileSync(output)).digest('hex')
fs.writeFileSync(`${output}.sha256`, `${digest}  ${path.basename(output)}\n`, { flag: 'wx' })
console.log(
  `Backup archive created at ${output}; store it with restricted access (it contains password hashes).`
)
