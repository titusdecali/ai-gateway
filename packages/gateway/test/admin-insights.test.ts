import { expect, test } from 'vitest'
import { facts, INSIGHTS_NAMESPACE, MAX_PER_HOUR } from '../src/admin/insights'
import { overview, parseFilter } from '../src/admin/reports'
import { setSetting } from '../src/settings'
import { addUser, signedIn } from './admin-helpers'
import { makeDeps, seed } from './helpers'

const HOUR = 3_600_000

/** A fake provider: records each request body and answers with `text`, or with HTTP `status` when it is not 200. */
function provider(text = 'Spend was $3.00.', status = 200) {
  const sent: any[] = []
  const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body)))
    if (status !== 200) return new Response('{"error":{"message":"overloaded"}}', { status })
    return Response.json({
      id: 'gen-1', model: 'x', choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1000, completion_tokens: 100 },
    })
  }) as unknown as typeof fetch
  return { sent, fetchImpl }
}

const setup = async (p = provider()) => {
  const ctx = await makeDeps(p.fetchImpl)
  await seed(ctx.deps)
  const now = ctx.deps.now()
  await ctx.deps.db.insertInto('call_logs').values({
    id: 'log1', time: now - HOUR, latency_ms: 100, status: 'ok', request_id: 'r1', namespace: 'billing.invoice-summary', tier: 'fast-smart', purpose: 'summary',
    actor_type: 'human', actor_id: 'u1', owner_id: null, token_id: null, provider: 'openrouter', provider_key_label: 'main', model: 'openrouter/anthropic/claude-haiku-5.5',
    attempts: '[]', attempt_count: 1, rule_id: null, rule_hits: null, input_tokens: 10, output_tokens: 5, cached_tokens: 0, cost_usd: 3, cost_source: 'computed', error_code: null, metadata: null,
  }).execute()
  const c = await signedIn(ctx.deps)
  const on = () => setSetting(ctx.deps.db, 'insights', { enabled: true, model: null }, now)
  const insightRows = () => ctx.deps.db.selectFrom('call_logs').selectAll().where('namespace', '=', INSIGHTS_NAMESPACE).orderBy('time').execute()
  return { ...ctx, c, p, now, on, insightRows }
}

test('insights are off until an admin turns them on, and nothing is sent while off', async () => {
  const { c, p } = await setup()
  expect(await (await c.get('/insights')).json()).toEqual({ enabled: false, model: null })
  const res = await c.post('/insights/report', { filter: {} })
  expect(res.status).toBe(403)
  expect(((await res.json()) as any).error.message).toBe('Insights are turned off.')
  expect(p.sent).toHaveLength(0)
})

test('a report sends the numbers and names, logs one call under gateway.insights, and returns the text and cost', async () => {
  const { c, p, on, insightRows } = await setup()
  await on()
  const res = await c.post('/insights/report', { filter: {} })
  expect(res.status).toBe(200)
  const body = (await res.json()) as any
  expect(body.text).toBe('Spend was $3.00.')
  // No model is pinned, so the pick is the tier fast-smart: the fast model, not the most expensive one.
  expect(body.model).toBe('openrouter/anthropic/claude-haiku-5.5')
  expect(body.costUsd).toBeCloseTo(1000 * 1e-6 + 100 * 5e-6, 8)

  expect(p.sent).toHaveLength(1)
  const [system, user] = p.sent[0].messages
  expect(system.role).toBe('system')
  expect(system.content).toContain('Use only numbers that are in the JSON')
  expect(user.content).toContain('"spendUsd":3')
  expect(user.content).toContain('billing.invoice-summary')
  expect(user.content).toContain('"name":"Ada"') // the actor is named, not shown as an id
  expect(JSON.stringify(p.sent[0])).not.toContain('sk-or-test-key')
  expect(p.sent[0].stream).not.toBe(true)

  const rows = await insightRows()
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ status: 'ok', purpose: 'report', actor_type: 'human', actor_id: 'u1', model: 'openrouter/anthropic/claude-haiku-5.5', input_tokens: 1000, output_tokens: 100 })
})

test('a chat question carries the conversation and the filter', async () => {
  const { c, p, on, insightRows } = await setup()
  await on()
  const messages = [{ role: 'user', content: 'Which namespace spent most?' }, { role: 'assistant', content: 'billing.' }, { role: 'user', content: 'And how many calls?' }]
  const res = await c.post('/insights/chat', { filter: { namespace: 'billing' }, messages })
  expect(res.status).toBe(200)
  const sent = p.sent[0].messages
  expect(sent).toHaveLength(4)
  expect(sent[0].content).toContain('"namespace":"billing"')
  expect(sent.slice(1)).toEqual(messages)
  expect((await insightRows())[0]!.purpose).toBe('chat')
  // The last message must be the question.
  expect((await c.post('/insights/chat', { filter: {}, messages: messages.slice(0, 2) })).status).toBe(400)
  // A bad filter value is refused before any model is called.
  expect((await c.post('/insights/chat', { filter: { status: 'nope' }, messages: messages.slice(0, 1) })).status).toBe(400)
  expect(p.sent).toHaveLength(1)
})

test('a failed model call is logged, and the answer says no model answered', async () => {
  const { c, on, insightRows } = await setup(provider('x', 503))
  await on()
  const res = await c.post('/insights/report', { filter: {} })
  expect(res.status).toBe(502)
  const rows = await insightRows()
  expect(rows.length).toBeGreaterThanOrEqual(1)
  expect(rows.every((r) => r.status === 'failed' && r.cost_usd === 0)).toBe(true)
})

test('one person gets a fixed number of answers an hour', async () => {
  const { deps, c, p, on, now } = await setup()
  await on()
  const row = (await deps.db.selectFrom('call_logs').selectAll().where('id', '=', 'log1').executeTakeFirstOrThrow())
  for (let i = 0; i < MAX_PER_HOUR; i++) await deps.db.insertInto('call_logs').values({ ...row, id: `i${i}`, request_id: `i${i}`, namespace: INSIGHTS_NAMESPACE, time: now - 1000 }).execute()
  const res = await c.post('/insights/report', { filter: {} })
  expect(res.status).toBe(429)
  expect(p.sent).toHaveLength(0)
})

test('only an admin changes the setting, and the model must be an active one', async () => {
  const { deps, c } = await setup()
  expect((await c.put('/insights', { enabled: true, model: 'nope/none' })).status).toBe(400)
  expect((await c.put('/insights', { enabled: true, model: 'openrouter/anthropic/claude-opus-5.5' })).status).toBe(200)
  expect(await (await c.get('/insights')).json()).toEqual({ enabled: true, model: 'openrouter/anthropic/claude-opus-5.5' })
  await addUser(deps, 'v1', 'viewer')
  const viewer = await signedIn(deps, 'v1@example.com')
  expect((await viewer.put('/insights', { enabled: false, model: null })).status).toBe(403)
  expect((await viewer.get('/insights')).status).toBe(200)
})

test('facts stay small and hold no ids of known people', async () => {
  const { deps, now } = await setup()
  const f = parseFilter({}, now)
  const text = facts(await overview(deps.db, f), f, new Map([['u1', 'Ada']]), now)
  expect(text.length).toBeLessThan(4000)
  expect(JSON.parse(text).actors).toEqual([{ name: 'Ada', spendUsd: 3, calls: 1 }])
})

test('the report is asked for in the page language', async () => {
  const { c, p, on } = await setup()
  await on()
  await c.post('/insights/report', { filter: {}, language: 'ko' })
  expect(p.sent[0].messages[0].content).toContain('Write the whole answer in Korean')
  await c.post('/insights/report', { filter: {} })
  expect(p.sent[1].messages[0].content).not.toContain('Korean')
  await c.post('/insights/chat', { filter: {}, language: 'ko', messages: [{ role: 'user', content: '지출이 왜 늘었나요?' }] })
  expect(p.sent[2].messages[0].content).toContain('Write the whole answer in Korean')
  expect((await c.post('/insights/report', { filter: {}, language: 'fr' })).status).toBe(400)
})
