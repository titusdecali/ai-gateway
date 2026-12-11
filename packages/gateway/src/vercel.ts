import type { IncomingMessage, ServerResponse } from 'node:http'
import { join } from 'node:path'
import { getRequestListener } from '@hono/node-server'
import { ensureSetupCodeIfNoneLive } from './admin/signin'
import { ensureInstance } from './instance'
import { createApp } from './app'
import { dashboardFromDir, pickSender } from './boot'
import { readConfig } from './config'
import { migrate } from './db/migrate'
import { openPostgres } from './db/open'
import type { Deps } from './pipeline'
import { PROVIDERS } from './providers'
import { DeferredWork } from './shutdown'
import { siteSource } from './site'
import { masterKeyFromSpec } from './vault-kms'

// The Vercel function. Vercel starts a copy when traffic needs it and may freeze it between calls, so there
// is no listening port and no timer. The scheduler calls POST /internal/jobs instead (see deploy/vercel.json).
// The build bundles this file as CommonJS into deploy/api/index.js and copies the dashboard to deploy/dashboard.

/** Connections per copy. Many copies can run at once, and each would otherwise open 10. */
const POOL_SIZE = 3

declare const __dirname: string

type Ready = { listener: (req: IncomingMessage, res: ServerResponse) => Promise<void> | void; work: DeferredWork }

async function start(): Promise<Ready> {
  const config = readConfig(process.env)
  if (!config.ok) throw new Error(config.message)
  if (config.databaseUrl.startsWith('sqlite:')) throw new Error('Vercel keeps no files between calls. Set DATABASE_URL to a Postgres URL.')
  const masterKey = await masterKeyFromSpec(config.masterKey, { env: process.env, fetch: globalThis.fetch })
  const db = openPostgres(config.databaseUrl, { max: POOL_SIZE })
  const applied = await migrate(db, 'postgres')
  if (applied > 0) console.log(`Applied ${applied} database migration(s).`)
  // A copy may be frozen as soon as the response is sent. The handler below waits for this work first.
  const work = new DeferredWork()
  const email = pickSender(config.email, globalThis.fetch)
  const deps: Deps = {
    db, masterKey, fetch: globalThis.fetch, now: () => Date.now(), providers: PROVIDERS,
    email, publicUrl: config.publicUrl, serverUrl: config.publicUrl, emailFrom: config.emailFrom,
    // The server's settings, then what an admin saved on the Settings page. Each request reads them again after 30 s.
    site: siteSource({ publicUrl: config.publicUrl, email, emailFrom: config.emailFrom, oidc: config.oidc }),
    defer: (p) => { work.add(p) },
  }
  Object.assign(deps, await deps.site!.get(deps))
  // The first start opens one hour to claim the gateway in the browser with no code.
  await ensureInstance(db, Date.now())
  const setupCode = await ensureSetupCodeIfNoneLive(deps)
  if (setupCode) console.log(`Setup code: ${setupCode} (open ${config.publicUrl ?? 'your Vercel URL'}/admin to finish setup)`)
  const app = createApp(deps, {
    dashboard: dashboardFromDir(join(__dirname, '..', 'dashboard')),
    ...(config.cronSecret ? { cronSecret: config.cronSecret } : {}),
  })
  return { listener: getRequestListener(app.fetch), work }
}

let ready: Promise<Ready> | null = null

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  // One start per copy. A failed start is tried again on the next call.
  ready ??= start().catch((e) => { ready = null; throw e })
  const { listener, work } = await ready
  await listener(req, res)
  await work.settled()
}
