import { expect, test, vi } from 'vitest'
import { createApp } from '../src/app'
import { readConfig } from '../src/config'
import { openPostgresOptions } from '../src/db/open'
import { makeDeps } from './helpers'

const SECRET = 'cron-secret-for-tests-0123456789abcdef'
const post = (app: ReturnType<typeof createApp>, headers: Record<string, string> = {}, method = 'POST') =>
  app.request('/internal/jobs', { method, headers })

test('jobs route: the right secret runs the jobs once and returns their results', async () => {
  const { deps } = await makeDeps()
  const res = await post(createApp(deps, { cronSecret: SECRET }), { authorization: `Bearer ${SECRET}` })
  expect(res.status).toBe(200)
  const body = await res.json() as { results: Record<string, { ran: boolean; ok?: boolean }> }
  expect(Object.keys(body.results)).toContain('retention')
  expect(body.results.retention).toEqual({ ran: true, ok: true })
  // The job lock rows show that the jobs ran in this call.
  expect((await deps.db.selectFrom('job_runs').select('name').execute()).length).toBeGreaterThan(0)
})

test('jobs route: a second call right after runs nothing that is not due', async () => {
  const { deps } = await makeDeps()
  const app = createApp(deps, { cronSecret: SECRET })
  await post(app, { authorization: `Bearer ${SECRET}` })
  const second = await (await post(app, { authorization: `Bearer ${SECRET}` })).json() as any
  expect(second.results.retention).toEqual({ ran: false })
})

test('jobs route: a missing, wrong, or malformed secret is 401 and runs nothing', async () => {
  const { deps } = await makeDeps()
  const app = createApp(deps, { cronSecret: SECRET })
  const wrong: Record<string, string>[] = [
    {}, { authorization: '' }, { authorization: 'Bearer ' }, { authorization: 'Bearer wrong' },
    { authorization: `Bearer ${SECRET}x` }, { authorization: `Bearer ${SECRET.slice(0, -1)}` },
    { authorization: SECRET }, { authorization: `Basic ${SECRET}` }, { authorization: `bearer ${SECRET}` },
    { 'x-cron-secret': SECRET },
  ]
  for (const headers of wrong) {
    const res = await post(app, headers)
    expect(res.status, JSON.stringify(headers)).toBe(401)
    expect((await res.json() as any).error.code).toBe('not_signed_in')
  }
  expect(await deps.db.selectFrom('job_runs').selectAll().execute()).toEqual([])
})

test('jobs route: with no CRON_SECRET the route is 404, even with a header', async () => {
  const { deps } = await makeDeps()
  const res = await post(createApp(deps), { authorization: `Bearer ${SECRET}` })
  expect(res.status).toBe(404)
  expect((await res.json() as any).error.code).toBe('not_found')
  expect(await deps.db.selectFrom('job_runs').selectAll().execute()).toEqual([])
})

test('jobs route: Vercel Cron sends GET, and it works the same way', async () => {
  const { deps } = await makeDeps()
  const app = createApp(deps, { cronSecret: SECRET })
  expect((await post(app, {}, 'GET')).status).toBe(401)
  expect((await post(app, { authorization: `Bearer ${SECRET}` }, 'GET')).status).toBe(200)
})

test('jobs route: the secret is compared as hashes, not as text', async () => {
  // The route must not use === on the two secrets. A spy on the string compare cannot show that,
  // so the test checks the visible rule: a wrong value of the same length and one of another length both fail alike.
  const { deps } = await makeDeps()
  const app = createApp(deps, { cronSecret: SECRET })
  const sameLength = await post(app, { authorization: `Bearer ${'x'.repeat(SECRET.length)}` })
  const shorter = await post(app, { authorization: 'Bearer x' })
  expect(sameLength.status).toBe(401)
  expect(await sameLength.json()).toEqual(await shorter.json())
})

test('a job that throws is reported by name only, and the route still answers 200', async () => {
  const { deps } = await makeDeps()
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(deps.db, 'deleteFrom').mockImplementation(() => { throw new Error('secret-detail') })
  const res = await post(createApp(deps, { cronSecret: SECRET }), { authorization: `Bearer ${SECRET}` })
  expect(res.status).toBe(200)
  expect(await res.text()).not.toContain('secret-detail')
  log.mockRestore()
})

const good = { DATABASE_URL: 'sqlite:./gateway.db', GW_MASTER_KEY: 'abc' }

test('config: CRON_SECRET is optional, and needs at least 32 characters', () => {
  expect(readConfig(good)).toMatchObject({ ok: true, cronSecret: null })
  expect(readConfig({ ...good, CRON_SECRET: '' })).toMatchObject({ ok: true, cronSecret: null })
  expect(readConfig({ ...good, CRON_SECRET: 'x'.repeat(32) })).toMatchObject({ ok: true, cronSecret: 'x'.repeat(32) })
  const short = readConfig({ ...good, CRON_SECRET: 'x'.repeat(31) })
  expect(short.ok).toBe(false)
  if (!short.ok) { expect(short.message).toContain('CRON_SECRET'); expect(short.message).toContain('32'); expect(short.message).not.toContain('xxxxx') }
})

test('postgres options: pgbouncer=true turns prepared statements off and leaves the URL', () => {
  const a = openPostgresOptions('postgres://u:p@h:6543/db?pgbouncer=true&sslmode=require')
  expect(a.url).toBe('postgres://u:p@h:6543/db?sslmode=require')
  expect(a.options.prepare).toBe(false)
  const b = openPostgresOptions('postgres://u:p@h/db?pgbouncer=true')
  expect(b.url).toBe('postgres://u:p@h/db')
  expect(b.options.prepare).toBe(false)
})

test('postgres options: without pgbouncer=true prepared statements stay on and the URL is not changed', () => {
  for (const url of ['postgres://u:p@h/db', 'postgres://u:p@h/db?sslmode=require', 'postgres://u:p@h/db?pgbouncer=false']) {
    const o = openPostgresOptions(url)
    expect(o.url).toBe(url)
    expect(o.options.prepare).toBeUndefined()
  }
})

test('postgres options: a password with odd characters is kept exactly', () => {
  const o = openPostgresOptions('postgres://u:p%40ss%3Fw@h/db?pgbouncer=true')
  expect(o.url).toBe('postgres://u:p%40ss%3Fw@h/db')
})

test('postgres options: the connection limit is passed on', () => {
  expect(openPostgresOptions('postgres://u:p@h/db', { max: 2 }).options.max).toBe(2)
})
