import { z } from 'zod'
import { fail } from '../errors'
import type { Deps } from '../pipeline'
import type { AdminApp } from './app'
import { approveCliLogin, CLI_LOGIN_TTL_MS, CLI_POLL_INTERVAL_SECONDS, findCliLogin, pollCliLogin, startCliLogin } from './cli-login'
import { dayOf, listLocalUsage, localUsageBody, storeLocalUsage } from './local-usage'
import { parseFilter } from './reports'
import { publicUser, readBody, requireRole } from './session'

/** Command-line sign-in and the import of usage that local coding agents report. */
export function cliRoutes(deps: Deps): (app: AdminApp) => void {
  return (app) => {
    const viewer = requireRole(deps, 'viewer')
    const engineer = requireRole(deps, 'engineer')

    // No session: the CLI has none yet. The device code is the secret, and only its hash is stored.
    app.post('/cli/login', async (c) => {
      const made = await startCliLogin(deps)
      if (!made) throw fail('rate_limited', 'Too many sign-in requests were started in the last minute.', 'Wait a minute and run the command again.')
      const base = (deps.publicUrl ?? new URL(c.req.url).origin).replace(/\/+$/, '')
      return c.json({
        deviceCode: made.deviceCode, userCode: made.userCode, verifyUrl: `${base}/admin/cli?code=${made.userCode}`,
        intervalSeconds: CLI_POLL_INTERVAL_SECONDS, expiresInSeconds: CLI_LOGIN_TTL_MS / 1000,
      })
    })

    // Declared before the `:userCode` routes, so "poll" is never read as a user code.
    app.post('/cli/login/poll', async (c) => {
      const body = await readBody(c, z.strictObject({ deviceCode: z.string().min(1).max(200) }))
      const r = await pollCliLogin(deps, body.deviceCode)
      if (r.state !== 'ok') return c.json({ state: r.state })
      return c.json({ state: 'ok', session: r.session, expiresAt: r.expiresAt, user: publicUser(r.user) })
    })

    const notFound = () => fail('not_found', 'No sign-in request has this code, or it has run out.', 'Run the command in the terminal again and use the new code.')

    app.get('/cli/login/:userCode', viewer, async (c) => {
      const found = await findCliLogin(deps, c.req.param('userCode'))
      if (!found) throw notFound()
      return c.json(found)
    })

    app.post('/cli/login/:userCode/approve', viewer, async (c) => {
      if (!(await approveCliLogin(deps, c.req.param('userCode'), c.get('user').id))) throw notFound()
      return c.json({ ok: true })
    })

    app.post('/usage/local', engineer, async (c) => {
      const body = await readBody(c, localUsageBody(deps.now()))
      return c.json(await storeLocalUsage(deps.db, c.get('user').id, body.rows, deps.now()))
    })

    app.get('/usage/local', viewer, async (c) => {
      const query = c.req.query()
      const f = parseFilter(query, deps.now())
      return c.json(await listLocalUsage(deps.db, { fromDay: dayOf(f.from), toDay: dayOf(f.to - 1), user: query.user || undefined }))
    })
  }
}
