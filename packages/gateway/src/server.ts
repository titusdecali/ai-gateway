import { fileURLToPath } from 'node:url'
import { serve } from '@hono/node-server'
import { SOURCES } from './catalog/sources'
import { parseOpenRouterModels } from './catalog/sources/openrouter'
import { getJson, type CatalogSource } from './catalog/sources/types'
import { ensureSetupCode } from './admin/signin'
import { ensureInstance } from './instance'
import { createApp } from './app'
import { dashboardFromDir, pickSender } from './boot'
import { FAKE_PROVIDER_PORT, readConfig } from './config'
import { openRouterCost } from './cost'
import { migrate } from './db/migrate'
import { openPostgres, openSqlite } from './db/open'
import { runJobs, type JobDeps } from './jobs'
import type { Deps } from './pipeline'
import { PROVIDERS } from './providers'
import { openAICompatible } from './providers/openai-compatible'
import { createShutdown, DeferredWork } from './shutdown'
import { siteSource } from './site'
import type { MasterKey } from './vault'
import { masterKeyFromSpec } from './vault-kms'

function exitWith(message: string): never {
  console.error(message)
  process.exit(1)
}

// Check every setting before the database is opened.
const config = readConfig(process.env)
if (!config.ok) exitWith(config.message)
let masterKey: MasterKey
try {
  masterKey = await masterKeyFromSpec(config.masterKey, { env: process.env, fetch: globalThis.fetch })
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
  serverUrl: config.publicUrl,
  emailFrom: config.emailFrom,
  // The server's settings, then what an admin saved on the Settings page. Filled in just below.
  site: siteSource({ publicUrl: config.publicUrl, email: emailSender, emailFrom: config.emailFrom, oidc: config.oidc }),
  ...(devFake ? { catalogSources: { ...SOURCES, fake: fakeSource } } : {}),
  defer: (p) => { work.add(p) },
}

Object.assign(deps, await deps.site!.get(deps))

// The first start opens one hour to claim the gateway in the browser with no code.
await ensureInstance(db, Date.now())
// While no user exists, the first admin can also be created with a one-time code. It is printed here and nowhere else.
const setupCode = await ensureSetupCode(deps)
if (setupCode) console.log(`Setup code: ${setupCode} (open ${config.publicUrl ?? `http://localhost:${config.port}`}/admin to finish setup)`)

// The built dashboard. The folder is missing until `pnpm --filter @ai-gateway/dashboard build` has run.
// The path works from the source (src/server.ts) and from the bundle (dist/server.js): both sit one
// folder below packages/gateway, so the dashboard is two folders up from either. The Docker image keeps this layout.
const DASHBOARD_DIR = fileURLToPath(new URL('../../dashboard/dist', import.meta.url))
const dashboard = dashboardFromDir(DASHBOARD_DIR)

const server = serve({ fetch: createApp(deps, { dashboard, ...(config.cronSecret ? { cronSecret: config.cronSecret } : {}) }).fetch, port: config.port }, () => {
  console.log(`AI Gateway listening on http://localhost:${config.port}`)
})
server.on('error', (e: NodeJS.ErrnoException) => {
  exitWith(e.code === 'EADDRINUSE' ? `Port ${config.port} is already in use. Set PORT to a free port.` : `Could not start the server: ${e.code ?? e.name}.`)
})

// Jobs are checked once a minute. Each job skips itself unless it is due (alerts 5 minutes, sync 6 hours, daily jobs).
const JOBS_TICK_MS = 60_000
// A run can last longer than one tick. A second run must not start while the first is open.
let jobsRunning = false
async function tickJobs() {
  if (jobsRunning) return
  jobsRunning = true
  try {
    // An email service saved on the Settings page since the last run is used now.
    Object.assign(deps, await deps.site!.get(deps))
    const jobDeps: JobDeps = { db, masterKey, fetch: deps.fetch, now: deps.now, email: deps.email, publicUrl: deps.publicUrl, emailFrom: deps.emailFrom }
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
