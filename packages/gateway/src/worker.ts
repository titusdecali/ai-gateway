// The Cloudflare Workers entry. Wrangler bundles this file (wrangler.jsonc at repo root).
// It must import nothing that only runs on Node: no better-sqlite3, postgres, nodemailer, or `node:` module.
// So it does not import ./boot (node:fs, SMTP), ./db/open (native and Postgres drivers), or ./server.

import { ensureSetupCodeIfNoneLive, needsSetup } from './admin/signin'
import type { Dashboard } from './admin/static'
import { createApp } from './app'
import { readConfig } from './config'
import { openD1, type D1Like } from './db/d1'
import { migrateD1 } from './db/migrate-d1'
import type { Db } from './db/types'
import { cloudflareSender, isSendEmailBinding } from './email/cloudflare'
import { pickHttpSender } from './email/index'
import { ensureInstance } from './instance'
import { runJobs, type JobDeps } from './jobs'
import type { Deps } from './pipeline'
import { PROVIDERS } from './providers'
import { siteSource, type SiteSource } from './site'
import type { MasterKey } from './vault'
import { masterKeyFromSpec } from './vault-kms'

/** Bindings and settings of the Worker. The names are the same as the environment variables of the Node server. */
export interface WorkerEnv {
  /** The D1 database. */
  DB: D1Like
  /** The built dashboard, from the `assets` setting in wrangler.jsonc. */
  ASSETS: { fetch(request: Request): Promise<Response> }
  /** Optional on Workers. Without it, the gateway makes its own key on the first start and keeps it in D1. */
  GW_MASTER_KEY?: string
  /** Optional: a `send_email` binding named EMAIL. Sends email through Cloudflare when no email provider key is set. */
  EMAIL?: unknown
  [setting: string]: unknown
}

interface WorkerContext { waitUntil(p: Promise<unknown>): void }
interface ScheduledEvent { cron: string; scheduledTime: number }

export interface WorkerOptions {
  /** Used for every outgoing call: providers, email, KMS. Tests pass a fake. */
  fetch?: typeof fetch
  now?: () => number
}

function assetsDashboard(assets: WorkerEnv['ASSETS']): Dashboard {
  return {
    async read(path) {
      // The path is already checked by the dashboard route. Assets are looked up by path under one fixed host name.
      const res = await assets.fetch(new Request(`https://assets.invalid/${path}`))
      if (!res.ok) return null
      return { body: new Uint8Array(await res.arrayBuffer()), contentType: res.headers.get('content-type') ?? 'application/octet-stream' }
    },
  }
}

const json = (body: unknown, status: number) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

export function createWorker(options: WorkerOptions = {}) {
  // Each call goes through a wrapper: a bare `fetch` taken off the global object fails on Workers.
  const doFetch: typeof fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init))
  const now = options.now ?? (() => Date.now())

  // What a copy of the Worker keeps between requests. Only finished values, never a pending promise:
  // a request must not wait on work that another request started.
  let migrated = false
  let instanceReady = false
  let ownKey: string | null = null
  let master: { spec: string; key: MasterKey } | null = null
  let warnedSmtp = false
  // The Worker's own settings change only with a new deploy, which starts new copies, so one source per copy is enough.
  // It reads the Settings page's saved values again after 30 s.
  let site: SiteSource | null = null

  async function prepare(env: WorkerEnv, ctx: WorkerContext): Promise<{ deps: Deps; jobDeps: JobDeps; dashboard: Dashboard; cronSecret: string | null }> {
    // Settings are the string values. The DB and ASSETS bindings are objects.
    const strings: Record<string, string | undefined> = {}
    for (const [k, v] of Object.entries(env)) if (typeof v === 'string') strings[k] = v

    if (!migrated) {
      const applied = await migrateD1(env.DB)
      if (applied > 0) console.log(`Applied ${applied} database migration(s).`)
      migrated = true
    }
    const db = openD1(env.DB)
    // A one-click deploy asks for nothing, so the gateway makes its own master key on the first start.
    // It lives in D1 next to the data. Setting GW_MASTER_KEY (or a KMS key) keeps it apart; see docs/hosts/cloudflare.md.
    if (!instanceReady) {
      ownKey = (await ensureInstance(db, now(), { makeMasterKey: !strings.GW_MASTER_KEY })).masterKey
      instanceReady = true
    }
    if (!strings.GW_MASTER_KEY && ownKey) strings.GW_MASTER_KEY = ownKey

    // readConfig also wants DATABASE_URL, which a Worker does not have. The D1 binding stands in for it.
    const config = readConfig({ ...strings, DATABASE_URL: 'sqlite:d1' })
    if (!config.ok) throw new Error(config.message)

    // A master key from a cloud key service keeps its access token between requests. Secrets change only with a new deploy, which starts new copies.
    if (!master || master.spec !== config.masterKey) master = { spec: config.masterKey, key: await masterKeyFromSpec(config.masterKey, { env: strings, fetch: doFetch, now }) }

    if (config.email.smtpUrl && !warnedSmtp) {
      warnedSmtp = true
      console.warn('SMTP_URL is ignored: Workers cannot open SMTP connections. Add the EMAIL send_email binding, or set RESEND_API_KEY, POSTMARK_SERVER_TOKEN, or SES_REGION with AWS keys.')
    }
    // A provider key set on the Worker wins. Otherwise Cloudflare's own email, when the EMAIL binding is there.
    const email = pickHttpSender({ resendApiKey: config.email.resendApiKey, postmarkServerToken: config.email.postmarkServerToken, ses: config.email.ses }, doFetch)
      ?? (isSendEmailBinding(env.EMAIL) ? cloudflareSender(env.EMAIL) : null)

    site ??= siteSource({ publicUrl: config.publicUrl, email, emailFrom: config.emailFrom, oidc: config.oidc })
    const deps: Deps = {
      db, masterKey: master.key, fetch: doFetch, now, providers: PROVIDERS, email, publicUrl: config.publicUrl, serverUrl: config.publicUrl, emailFrom: config.emailFrom,
      site, defer: (p) => ctx.waitUntil(p),
    }
    // What an admin saved on the Settings page fills in what the Worker's settings leave out.
    Object.assign(deps, await site.get(deps))
    // While no user exists, the first admin is created with a one-time code, printed to the Worker log.
    if (await needsSetup(db)) {
      const code = await ensureSetupCodeIfNoneLive(deps)
      if (code) console.log(`Setup code: ${code} (open ${deps.publicUrl ?? 'your Worker address'}/admin to finish setup)`)
    }
    const jobDeps: JobDeps = { db, masterKey: deps.masterKey, fetch: doFetch, now, email: deps.email, publicUrl: deps.publicUrl, emailFrom: deps.emailFrom }
    return { deps, jobDeps, dashboard: assetsDashboard(env.ASSETS), cronSecret: config.cronSecret }
  }

  return {
    async fetch(request: Request, env: WorkerEnv, ctx: WorkerContext): Promise<Response> {
      let ready: Awaited<ReturnType<typeof prepare>>
      try {
        ready = await prepare(env, ctx)
      } catch (e) {
        // Setting errors never hold a secret value. The log gets the exact text. The caller gets a pointer.
        console.error(`gateway: could not start. ${e instanceof Error ? e.message : 'Unknown error.'}`)
        return json({ error: { code: 'internal_error', message: 'The gateway could not start.', fix: 'The owner should read the Worker log for the setting that is wrong. See docs/hosts/cloudflare.md.' } }, 500)
      }
      return createApp(ready.deps, { dashboard: ready.dashboard, ...(ready.cronSecret ? { cronSecret: ready.cronSecret } : {}) }).fetch(request)
    },

    async scheduled(_event: ScheduledEvent, env: WorkerEnv, ctx: WorkerContext): Promise<void> {
      ctx.waitUntil((async () => {
        try {
          const { jobDeps } = await prepare(env, ctx)
          const results = await runJobs(jobDeps)
          for (const [name, r] of Object.entries(results)) if (r.ok === false) console.error(`gateway: job ${name} failed: ${r.error ?? 'Error'}`)
        } catch (e) {
          // The name only: a message could hold a secret.
          console.error('gateway: background jobs failed:', e instanceof Error ? e.name : 'unknown error')
        }
      })())
    },
  }
}

export default createWorker()
