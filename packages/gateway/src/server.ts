import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { serve } from '@hono/node-server'
import { buildOidcClients } from './admin/oidc'
import { SOURCES } from './catalog/sources'
import { parseOpenRouterModels } from './catalog/sources/openrouter'
import { getJson, type CatalogSource } from './catalog/sources/types'
import { ensureSetupCode } from './admin/signin'
import type { Dashboard } from './admin/static'
import { createApp } from './app'
import { FAKE_PROVIDER_PORT, readConfig } from './config'
import { openRouterCost } from './cost'
import { migrate } from './db/migrate'
import { openPostgres, openSqlite } from './db/open'
import { pickHttpSender, type EmailEnv, type EmailSender } from './email/index'
import { smtpSender } from './email/smtp'
import { runJobs, type JobDeps } from './jobs'
import type { Deps } from './pipeline'
import { PROVIDERS } from './providers'
import { openAICompatible } from './providers/openai-compatible'
import { createShutdown, DeferredWork } from './shutdown'
import { envMasterKey, type MasterKey } from './vault'

function exitWith(message: string): never {
  console.error(message)
  process.exit(1)
}

// Check every setting before the database is opened.
const config = readConfig(process.env)
if (!config.ok) exitWith(config.message)
let masterKey: MasterKey
try {
  masterKey = await envMasterKey(config.masterKey)
} catch (e) {
  // The vault message never contains the key.
  exitWith(e instanceof Error ? e.message : 'GW_MASTER_KEY is not valid.')
}

// Dev only: `GW_DEV_FAKE_PROVIDER=1` adds a provider that points at scripts/fake-provider.ts.
const devFake = process.env.GW_DEV_FAKE_PROVIDER === '1'
if (devFake) console.warn('Dev fake provider is ON. Do not use this in production.')
const providers = devFake
  ? { ...PROVIDERS, fake: openAICompatible({ id: 'fake', baseUrl: `http://localhost:${FAKE_PROVIDER_PORT}/v1`, maxTokensField: 'max_completion_tokens', streamUsageOption: false, reportedCost: openRouterCost }) }
  : PROVIDERS
// The fake provider's model list is in OpenRouter's shape. With it, "Sync now" finds the fake models.
const fakeSource: CatalogSource = {
  provider: 'fake',
  async list(_apiKey, fetchFn) { return parseOpenRouterModels(await getJson(fetchFn, `http://localhost:${FAKE_PROVIDER_PORT}/v1/models`, {})) },
}

// Sender order: Resend, Postmark, SMTP, SES. pickHttpSender never returns SMTP, so SMTP is placed here.
function pickSender(env: EmailEnv, fetchFn: typeof fetch): EmailSender | null {
  if (env.resendApiKey || env.postmarkServerToken) return pickHttpSender({ resendApiKey: env.resendApiKey, postmarkServerToken: env.postmarkServerToken }, fetchFn)
  if (env.smtpUrl) return smtpSender(env.smtpUrl)
  return pickHttpSender({ ses: env.ses }, fetchFn)
}
const emailSender = pickSender(config.email, globalThis.fetch)
if (emailSender && !config.emailFrom) console.warn('Email credentials are set but EMAIL_FROM is not. Alerts are recorded without email.')

const isPostgres = !config.databaseUrl.startsWith('sqlite:')
const db = isPostgres ? openPostgres(config.databaseUrl) : openSqlite(config.databaseUrl.replace(/^sqlite:/, ''))
const applied = await migrate(db, isPostgres ? 'postgres' : 'sqlite')
if (applied > 0) console.log(`Applied ${applied} database migration(s).`)

// Every deferred promise is tracked, so a stop can wait for it.
const work = new DeferredWork()
const deps: Deps = {
  db,
  masterKey,
  fetch: globalThis.fetch,
  now: () => Date.now(),
  providers,
  email: emailSender,
  publicUrl: config.publicUrl,
  emailFrom: config.emailFrom,
  // readConfig requires PUBLIC_URL whenever a provider is set.
  oidc: config.publicUrl ? buildOidcClients(config.oidc, config.publicUrl) : {},
  ...(devFake ? { catalogSources: { ...SOURCES, fake: fakeSource } } : {}),
  defer: (p) => { work.add(p) },
}

// While no user exists, the first admin is created with a one-time code. It is printed here and nowhere else.
const setupCode = await ensureSetupCode(deps)
if (setupCode) console.log(`Setup code: ${setupCode} (open ${config.publicUrl ?? `http://localhost:${config.port}`}/admin to finish setup)`)

// The built dashboard. The folder is missing until `pnpm --filter @ai-gateway/dashboard build` has run.
// The path works from the source (src/server.ts) and from the bundle (dist/server.js): both sit one
// folder below packages/gateway, so the dashboard is two folders up from either. The Docker image keeps this layout.
const DASHBOARD_DIR = fileURLToPath(new URL('../../dashboard/dist', import.meta.url))
const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.map': 'application/json', '.txt': 'text/plain; charset=utf-8',
}
const dashboard: Dashboard | undefined = existsSync(DASHBOARD_DIR)
  ? {
    async read(path) {
      // The path is already checked. This second check keeps a bug there from reaching the disk.
      const file = resolve(DASHBOARD_DIR, path)
      if (!file.startsWith(join(DASHBOARD_DIR, '/'))) return null
      try {
        return { body: new Uint8Array(await readFile(file)), contentType: CONTENT_TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream' }
      } catch { return null }
    },
  }
  : undefined

const server = serve({ fetch: createApp(deps, { dashboard }).fetch, port: config.port }, () => {
  console.log(`AI Gateway listening on http://localhost:${config.port}`)
})
server.on('error', (e: NodeJS.ErrnoException) => {
  exitWith(e.code === 'EADDRINUSE' ? `Port ${config.port} is already in use. Set PORT to a free port.` : `Could not start the server: ${e.code ?? e.name}.`)
})

// Jobs are checked once a minute. Each job skips itself unless it is due (alerts 5 minutes, sync 6 hours, daily jobs).
const JOBS_TICK_MS = 60_000
const jobDeps: JobDeps = { db, masterKey, fetch: deps.fetch, now: deps.now, email: deps.email, publicUrl: deps.publicUrl, emailFrom: config.emailFrom }
// A run can last longer than one tick. A second run must not start while the first is open.
let jobsRunning = false
async function tickJobs() {
  if (jobsRunning) return
  jobsRunning = true
  try {
    const results = await runJobs(jobDeps)
    for (const [name, r] of Object.entries(results)) if (r.ok === false) console.error(`gateway: job ${name} failed: ${r.error ?? 'Error'}`)
  } catch (e) {
    // Name only: the message could hold a secret.
    console.error('Background jobs failed:', e instanceof Error ? e.name : 'unknown error')
  } finally {
    jobsRunning = false
  }
}
const jobsTimer = setInterval(() => { work.add(tickJobs()) }, JOBS_TICK_MS)
work.add(tickJobs())

// A stop (docker stop, a deploy, Ctrl-C) finishes open work first. Docker waits 10 s by default, so the compose file allows 30.
const shutdown = createShutdown({
  server, work, exit: (code) => process.exit(code),
  stopTimers: () => clearInterval(jobsTimer),
  closeDb: () => db.destroy(),
})
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => { void shutdown() })
