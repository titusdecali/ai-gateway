import { Hono, type Context } from 'hono'
import { sql } from 'kysely'
import { bodyLimit } from 'hono/body-limit'
import { createAdminApp, type AdminApp } from './admin/app'
import { defaultAdminRoutes } from './admin/routes'
import { mountDashboard, type Dashboard } from './admin/static'
import { openAIDefaults, parseNative, parseOpenAI } from './envelope'
import { listModels, listTiers } from './discovery'
import { describeError, errorBody, fail } from './errors'
import { runJobs } from './jobs'
import { handleCall, type Deps } from './pipeline'
import { hashToken } from './tokens'

// Large enough for a long prompt with a few inline images.
// Small enough that one request cannot fill memory.
const MAX_BODY_BYTES = 10 * 1024 * 1024
// A health check that waits longer than a load balancer or Docker would is no help. 3 s is under their usual 5 s limit.
export const HEALTH_TIMEOUT_MS = 3000

/** Equal text, checked in time that does not depend on where the texts differ. Both are fixed-length hashes. */
function sameHash(a: string, b: string): boolean {
  let diff = a.length ^ b.length
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0)
  return diff === 0
}

export interface AppOptions {
  maxBodyBytes?: number
  /** Extra admin routes. Each function adds its routes to the admin app. */
  adminRoutes?: ((app: AdminApp) => void)[]
  /** Built dashboard files. When missing, /admin answers a "not built" page. */
  dashboard?: Dashboard
  /** Turns on POST /internal/jobs. Without it the route is a 404. */
  cronSecret?: string
}

export function createApp(deps: Deps, options: AppOptions = {}): Hono {
  const app = new Hono()

  // No log row is written for an oversized body. No token has been checked yet,
  // so there is no actor to put in the row.
  const limit = bodyLimit({
    maxSize: options.maxBodyBytes ?? MAX_BODY_BYTES,
    onError: (c) => c.json(
      errorBody(fail('envelope_invalid', 'The request body is larger than 10 MB.', 'Send a smaller request. Move large files out of the prompt.')),
      413,
    ),
  })

  // The Settings page's saved email, address, and sign-in. Kept for a short time, so most requests read nothing.
  const site = deps.site
  if (site) app.use('*', async (_c, next) => { Object.assign(deps, await site.get(deps)); await next() })

  // One cheap query. A database that fails or is too slow makes the gateway unhealthy, so a host can restart it.
  app.get('/healthz', async (c) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        sql`SELECT 1`.execute(deps.db),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), HEALTH_TIMEOUT_MS) }),
      ])
      return c.json({ ok: true })
    } catch {
      return c.json({ ok: false }, 503)
    } finally {
      clearTimeout(timer)
    }
  })

  // For hosts whose scheduler calls the jobs (Vercel Cron, Cloud Scheduler, EventBridge). The secret is
  // compared as two hashes, in constant time. Vercel Cron sends GET, so GET works too.
  const cronSecret = options.cronSecret
  const runCron = async (c: Context) => {
    if (!cronSecret) return c.json(errorBody(fail('not_found', 'No such endpoint.', 'Check the path.')), 404)
    const given = /^Bearer (.+)$/.exec(c.req.header('authorization') ?? '')?.[1] ?? ''
    if (!sameHash(await hashToken(given), await hashToken(cronSecret))) {
      return c.json(errorBody(fail('not_signed_in', 'The job secret is missing or wrong.', 'Send the header "Authorization: Bearer <CRON_SECRET>".')), 401)
    }
    const { db, masterKey, fetch, now, email, publicUrl, emailFrom } = deps
    return c.json({ results: await runJobs({ db, masterKey, fetch, now, email, publicUrl, emailFrom }) })
  }
  app.post('/internal/jobs', runCron)
  app.get('/internal/jobs', runCron)

  // A body that is not JSON becomes `undefined`. The parser then rejects it as
  // envelope_invalid, inside handleCall, so the rejection is logged with the actor.
  app.post('/v1/run', limit, async (c) => {
    const body: unknown = await c.req.json().catch(() => undefined)
    return handleCall(deps, c.req.header('authorization'), (_token) => parseNative(body), 'native')
  })

  app.post('/v1/chat/completions', limit, async (c) => {
    const body: unknown = await c.req.json().catch(() => undefined)
    return handleCall(deps, c.req.header('authorization'), (token) => parseOpenAI(body, (name) => c.req.header(name), openAIDefaults(token)), 'openai')
  })

  // Discovery: what may this token use. No AI call is made and no log row is written.
  app.get('/v1/models', (c) => listModels(deps, c.req.header('authorization')))
  app.get('/v1/tiers', (c) => listTiers(deps, c.req.header('authorization'), c.req.query('namespace')))

  // A person who opens the bare address (Cloudflare's "Visit" button does) lands on the dashboard. Programs still get JSON.
  app.get('/', (c, next) => ((c.req.header('accept') ?? '').includes('text/html') ? c.redirect('/admin', 302) : next()))

  // The admin API has its own guards and its own error handling.
  app.route('/admin/api', createAdminApp(deps, [...(options.adminRoutes ?? []), ...defaultAdminRoutes(deps)]))
  mountDashboard(app, options.dashboard)

  // Last resort. handleCall already answers its own errors. Nothing from the error goes to the caller.
  app.onError((err, c) => {
    console.error(`gateway: unhandled error. ${describeError(err)}`)
    return c.json(
      errorBody(fail('internal_error', 'The gateway hit an internal error.', 'Try again. If it keeps failing, tell an admin and give them the request_id.')),
      500,
    )
  })

  app.notFound((c) => c.json(
    errorBody(fail('not_found', 'No such endpoint.', 'Use POST /v1/run, POST /v1/chat/completions, GET /v1/models, or GET /v1/tiers.')),
    404,
  ))

  return app
}
