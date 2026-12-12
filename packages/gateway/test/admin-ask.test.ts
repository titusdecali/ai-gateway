import { expect, test } from 'vitest'
import { chartMatchesFacts, INSIGHTS_NAMESPACE, matchFilter, MAX_PER_HOUR, parsePlan, splitChart } from '../src/admin/insights'
import { setSetting } from '../src/settings'
import { signedIn } from './admin-helpers'
import { makeDeps, seed } from './helpers'

// The Ask drawer: POST /insights/ask makes two model calls, a plan and then the answer.
const HOUR = 3_600_000
const DAY = 86_400_000
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10)

/** A fake provider that answers the calls in order with `texts`, and records each request body. */
function provider(...texts: string[]) {
  const sent: any[] = []
  const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body)))
    const text = texts[Math.min(sent.length - 1, texts.length - 1)]!
    return Response.json({
      id: 'gen-1', model: 'x', choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1000, completion_tokens: 100 },
    })
  }) as unknown as typeof fetch
  return { sent, fetchImpl }
}

const plan = (over: Record<string, unknown> = {}) => JSON.stringify({ from: '2023-11-01', to: '2023-11-14', groupBy: null, metric: 'spend', filter: {}, ...over })

async function setup(p: ReturnType<typeof provider>, enabled = true) {
  const ctx = await makeDeps(p.fetchImpl)
  await seed(ctx.deps)
  const now = ctx.deps.now()
  const row = {
    latency_ms: 100, status: 'ok' as const, tier: 'fast-smart', purpose: 'summary', actor_type: 'human' as const, owner_id: null, token_id: null,
    provider: 'openrouter', provider_key_label: 'main', model: 'openrouter/anthropic/claude-haiku-5.5', attempts: '[]', attempt_count: 1,
    rule_id: null, rule_hits: null, input_tokens: 10, output_tokens: 5, cached_tokens: 0, cost_source: 'computed' as const, error_code: null, metadata: null,
  }
  await ctx.deps.db.insertInto('call_logs').values([
    { ...row, id: 'l1', time: now - HOUR, request_id: 'r1', namespace: 'billing.invoice-summary', actor_id: 'u1', cost_usd: 3 },
    { ...row, id: 'l2', time: now - 2 * HOUR, request_id: 'r2', namespace: 'support.chat', actor_id: 'u1', cost_usd: 1.25 },
  ]).execute()
  if (enabled) await setSetting(ctx.deps.db, 'insights', { enabled: true, model: null }, now)
  const c = await signedIn(ctx.deps)
  const rows = () => ctx.deps.db.selectFrom('call_logs').selectAll().where('namespace', '=', INSIGHTS_NAMESPACE).orderBy('time').execute()
  return { ...ctx, c, now, rows }
}

const question = (content: string) => ({ messages: [{ role: 'user', content }] })

test('a plan grouped by app puts the grouped rows in the answer prompt, and both calls are logged', async () => {
  const p = provider(plan({ groupBy: 'app', filter: { caller: 'ada' } }), 'Billing spent most, $3.00.')
  const { c, rows } = await setup(p)
  const res = await c.post('/insights/ask', { ...question('What did each app spend?'), language: 'en' })
  expect(res.status).toBe(200)
  const body = (await res.json()) as any
  expect(body).toMatchObject({ text: 'Billing spent most, $3.00.', chart: null, model: 'openrouter/anthropic/claude-haiku-5.5', range: { from: '2023-11-01', to: '2023-11-14' } })
  // Two calls, both paid for.
  expect(body.costUsd).toBeCloseTo(2 * (1000 * 1e-6 + 100 * 5e-6), 8)

  expect(p.sent).toHaveLength(2)
  const planSystem = p.sent[0].messages[0].content as string
  expect(planSystem).toContain('Today (UTC): 2023-11-14')
  expect(planSystem).toContain('billing.invoice-summary') // the known values
  expect(planSystem).toContain('"Ada"') // people by name, not id
  expect(p.sent[0].messages.at(-1)).toEqual({ role: 'user', content: 'What did each app spend?' })

  const answerSystem = p.sent[1].messages[0].content as string
  expect(answerSystem).toContain('The grouped rows (by app')
  expect(answerSystem).toContain('{"app":"billing.invoice-summary","spendUsd":3,"calls":1,"failedOrBlocked":0}')
  expect(answerSystem).toContain('{"app":"support.chat","spendUsd":1.25,"calls":1,"failedOrBlocked":0}')
  // "ada" became the person's id in the filter.
  expect(answerSystem).toContain('"actor":"u1"')
  expect(JSON.stringify(p.sent)).not.toContain('sk-or-test-key')

  expect((await rows()).map((r) => r.purpose)).toEqual(['plan', 'chat'])
})

test('a plan that does not parse falls back to the last 30 days with no grouping', async () => {
  const p = provider('Sure! Here is the plan you wanted.', 'Spend was $4.25.')
  const { c, now } = await setup(p)
  const body = (await (await c.post('/insights/ask', question('How are we doing?'))).json()) as any
  expect(body.range).toEqual({ from: day(now - 29 * DAY), to: day(now) })
  expect(p.sent[1].messages[0].content).not.toContain('The grouped rows')
  expect(p.sent[1].messages[0].content).toContain('"usedDefaultRange":true')
})

test('a valid chart block is returned parsed and taken out of the text', async () => {
  const chart = { type: 'bar', title: 'Spend by app', unit: 'usd', labels: ['billing', 'support'], series: [{ name: 'Spend', values: [3, 1.25, 99] }] }
  const p = provider(plan(), `Billing leads.\n\n\`\`\`chart\n${JSON.stringify(chart)}\n\`\`\``)
  const { c } = await setup(p)
  const body = (await (await c.post('/insights/ask', question('Spend by app?'))).json()) as any
  expect(body.text).toBe('Billing leads.')
  // The extra value past the last label is cut off.
  expect(body.chart).toEqual({ ...chart, series: [{ name: 'Spend', values: [3, 1.25] }] })
})

test('an invalid chart block is dropped, and the text stays', async () => {
  expect(splitChart('Text.\n```chart\n{"type":"pie","title":"x","unit":"usd","labels":["a"],"series":[{"name":"s","values":[1]}]}\n```')).toEqual({ text: 'Text.', chart: null, hint: { type: null, title: 'x' } })
  expect(splitChart('Text.\n```chart\n{"type":"bar","title":"x","unit":"usd","labels":["a","b"],"series":[{"name":"s","values":[1]}]}\n```').chart).toBeNull()
  expect(splitChart('Text.\n```chart\nnot json\n```').chart).toBeNull()
  // Cut off by the output limit: the half block is removed too.
  expect(splitChart('Text.\n```chart\n{"type":"bar"')).toEqual({ text: 'Text.', chart: null, hint: null })
  // Too many labels and series are clamped, long text is cut.
  const many = { type: 'line', title: 't'.repeat(500), unit: 'calls', labels: Array.from({ length: 40 }, (_, i) => `d${i}`), series: Array.from({ length: 5 }, (_, i) => ({ name: `s${i}`, values: Array(40).fill(1) })) }
  const clamped = splitChart('```chart\n' + JSON.stringify(many) + '\n```').chart!
  expect(clamped.labels).toHaveLength(31)
  expect(clamped.series).toHaveLength(3)
  expect(clamped.series[0]!.values).toHaveLength(31)
  expect(clamped.title).toHaveLength(120)

  const p = provider(plan(), 'Answer.\n```chart\n{"type":"bar","labels":[]}\n```')
  const { c } = await setup(p)
  const body = (await (await c.post('/insights/ask', question('Spend?'))).json()) as any
  expect(body).toMatchObject({ text: 'Answer.', chart: null })
})

test('with insights off the question is refused and nothing is sent', async () => {
  const p = provider(plan(), 'x')
  const { c } = await setup(p, false)
  const res = await c.post('/insights/ask', question('Spend?'))
  expect(res.status).toBe(403)
  expect(p.sent).toHaveLength(0)
  // The last message must be the question, and old fields are refused.
  const { c: c2 } = await setup(provider(plan(), 'x'))
  expect((await c2.post('/insights/ask', { messages: [{ role: 'assistant', content: 'hi' }] })).status).toBe(400)
  expect((await c2.post('/insights/ask', { ...question('x'), filter: {} })).status).toBe(400)
})

test('a question is refused before the plan when its answer would pass the hourly limit', async () => {
  const p = provider(plan(), 'x')
  const { deps, c, now } = await setup(p)
  const row = await deps.db.selectFrom('call_logs').selectAll().where('id', '=', 'l1').executeTakeFirstOrThrow()
  for (let i = 0; i < MAX_PER_HOUR - 1; i++) await deps.db.insertInto('call_logs').values({ ...row, id: `i${i}`, request_id: `i${i}`, namespace: INSIGHTS_NAMESPACE, time: now - 1000 }).execute()
  expect((await c.post('/insights/ask', question('Spend?'))).status).toBe(429)
  expect(p.sent).toHaveLength(0)
})

test('the plan is clamped to tomorrow, 400 days back, and at least one day', () => {
  const now = Date.UTC(2026, 11, 12, 15)
  const today = Date.UTC(2026, 11, 12)
  const wide = parsePlan(plan({ from: '2000-01-01', to: '2099-01-01', groupBy: 'model', metric: 'calls' }), now)
  expect(wide.to).toBe(today + 2 * DAY) // tomorrow is the last day included
  expect(wide.to - wide.from).toBe(400 * DAY)
  expect(wide).toMatchObject({ groupBy: 'model', metric: 'calls', fallback: false })

  const backwards = parsePlan(plan({ from: '2026-12-10', to: '2026-12-01' }), now)
  expect([day(backwards.from), backwards.to - backwards.from]).toEqual(['2026-12-01', DAY])

  const old = parsePlan(plan({ from: '2001-01-01', to: '2001-02-01' }), now)
  expect(old.from).toBe(today - 400 * DAY)
  expect(old.to - old.from).toBe(DAY)

  // A date that does not exist, a wrong groupBy, or no JSON: the default.
  for (const bad of [plan({ to: '2026-02-31' }), plan({ groupBy: 'week' }), '', '{"from":1}']) {
    expect(parsePlan(bad, now)).toEqual({ from: today - 29 * DAY, to: today + DAY, groupBy: null, metric: 'spend', filter: {}, fallback: true })
  }
  // A fenced plan with empty filter values and unknown keys is read.
  const fenced = parsePlan('```json\n' + plan({ filter: { app: 'billing', model: '', extra: 'x' }, metric: null }) + '\n```', now)
  expect(fenced).toMatchObject({ filter: { app: 'billing' }, metric: 'spend', fallback: false })
})

test('the answer says what the plan counted, and a plan that failed says so', async () => {
  const p = provider(plan({ groupBy: 'app', metric: 'calls', filter: { app: 'BILLING', caller: 'ada' } }), 'One call.')
  const { c } = await setup(p)
  const body = (await (await c.post('/insights/ask', question('Billing calls by Ada?'))).json()) as any
  // "BILLING" is the parent of billing.invoice-summary, so it is kept in the log's own case.
  expect(body.plan).toEqual({ groupBy: 'app', metric: 'calls', filter: { app: 'billing', caller: 'Ada' }, unmatched: {}, fallback: false })

  const bad = provider('no plan', 'Spend was $4.25.')
  const { c: c2 } = await setup(bad)
  expect(((await (await c2.post('/insights/ask', question('Spend this week?'))).json()) as any).plan.fallback).toBe(true)
})

test('a filter value that matches no name gets a fixed answer, with no numbers, no chart and no second call', async () => {
  const p = provider(plan({ groupBy: 'day', filter: { app: 'bakery', model: 'claude-haiku-5.5' } }), 'Bakery spend by day\n```chart {"type":"bar","title":"Bakery","unit":"usd","labels":["a"],"series":[{"name":"s","values":[4.25]}]}```')
  const { c } = await setup(p)
  const body = (await (await c.post('/insights/ask', question('What did bakery spend?'))).json()) as any
  expect(body.plan).toMatchObject({ filter: { model: 'openrouter/anthropic/claude-haiku-5.5' }, unmatched: { app: 'bakery' } })
  expect(body.text).toBe('No app named "bakery" has calls in this range. Known apps: billing.invoice-summary, support.chat.')
  expect(body.chart).toBeNull()
  expect(body.text).not.toContain('$')
  // Only the plan call was made.
  expect(p.sent).toHaveLength(1)
})

test('matching ignores case, reads people by name, and a model by the end of its id', () => {
  const v = { namespaces: ['support.chat', 'Billing'], actors: ['u1', 'triage-bot'], owners: ['u1'], models: ['openrouter/a/m-1', 'openai/m-1', 'openai/m-2'], providers: ['openrouter'] }
  const people = new Map([['u1', 'Ada'], ['u2', 'Bo']])
  const m = matchFilter({ app: 'billing', caller: 'TRIAGE-BOT', owner: 'bo', model: 'm-2', provider: 'OpenRouter' }, v, people)
  expect(m.query).toEqual({ app: 'Billing', caller: 'triage-bot', owner: 'u2', model: 'openai/m-2', provider: 'openrouter' })
  expect(m.shown).toMatchObject({ owner: 'Bo' })
  // "m-1" ends two ids, so it matches none. "support.c" is not a whole part of a name.
  expect(matchFilter({ model: 'm-1', app: 'support.c' }, v, people).unmatched).toEqual({ model: 'm-1', app: 'support.c' })
})

test('a breakdown chart is drawn from the rows, not from the numbers the model typed', async () => {
  const typed = { type: 'line', title: 'Spend by app', unit: 'percent', labels: ['x'], series: [{ name: 'S', values: [99] }] }
  const p = provider(plan({ groupBy: 'app' }), `Billing leads.\n\`\`\`chart\n${JSON.stringify(typed)}\n\`\`\``)
  const { c } = await setup(p)
  const body = (await (await c.post('/insights/ask', { ...question('Spend by app?'), language: 'ko' })).json()) as any
  // A line across apps would draw a trend that is not there, so it becomes bars.
  expect(body.chart).toEqual({
    type: 'bar', title: 'Spend by app', unit: 'usd',
    // The plan call is in the log by now, so it is a row too.
    labels: ['billing.invoice-summary', 'support.chat', INSIGHTS_NAMESPACE], series: [{ name: '지출', values: [3, 1.25, 0.0015] }],
  })
  // No chart block: no chart.
  const none = provider(plan({ groupBy: 'caller' }), 'Ada spent most.')
  const { c: c2 } = await setup(none)
  expect(((await (await c2.post('/insights/ask', question('Who spent most?'))).json()) as any).chart).toBeNull()
})

test('without a breakdown, the model chart stays only when every value is in the data', () => {
  const facts = JSON.stringify({ totals: { spendUsd: 4.25, errorRate: 0.125 }, spendPerDay: [['2023-11-13', 1.25], ['2023-11-14', 3]] })
  const chart = (values: number[]) => ({ type: 'bar' as const, title: 't', unit: 'usd' as const, labels: values.map(String), series: [{ name: 's', values }] })
  expect(chartMatchesFacts(chart([3, 1.25, 4.2500001]), facts)).toBe(true)
  expect(chartMatchesFacts(chart([12.5]), facts)).toBe(true) // the error rate as a percent
  expect(chartMatchesFacts(chart([3, 1.52]), facts)).toBe(false) // two digits swapped
})

test('the facts end on the last day of the range, not the day after', async () => {
  const p = provider(plan({ from: '2023-11-06', to: '2023-11-12' }), 'x')
  const { c } = await setup(p)
  await c.post('/insights/ask', question('Spend last week?'))
  const facts = JSON.parse((p.sent[1].messages[0].content as string).split('The report data:\n')[1]!.split('\n\n')[0]!)
  expect(facts.range).toEqual({ from: '2023-11-06', to: '2023-11-12', days: 7 })
})

test('a spending limit for the whole gateway stops Ask and reports before any model call', async () => {
  const p = provider(plan(), 'x')
  const { deps, c, now } = await setup(p)
  await deps.db.insertInto('alert_rules').values({
    id: 'cap1', name: 'All', kind: 'cap', scope_type: 'all', scope_value: null, metric: 'spend', time_window: 'day',
    threshold: 2, recipients: '[]', notify_owner: 0, enabled: 1, created_at: now,
  }).execute()
  for (const res of [await c.post('/insights/ask', question('Spend?')), await c.post('/insights/report', { filter: {} })]) {
    expect(res.status).toBe(429)
    const error = ((await res.json()) as any).error
    expect(error.code).toBe('budget_exceeded')
    expect(error.message).toBe('The spending limit for the whole gateway is reached, so Ask is paused until 2023-11-15T00:00:00Z.')
  }
  expect(p.sent).toHaveLength(0)
  // A limit on another app does not stop it.
  await deps.db.updateTable('alert_rules').set({ scope_type: 'namespace', scope_value: 'billing' }).execute()
  expect((await c.post('/insights/ask', question('Spend?'))).status).toBe(200)
})

test('parallel questions cannot pass the hourly limit, and each call is one log row', async () => {
  const p = provider('Spend was $4.25.')
  const { deps, c, now, rows } = await setup(p)
  const row = await deps.db.selectFrom('call_logs').selectAll().where('id', '=', 'l1').executeTakeFirstOrThrow()
  for (let i = 0; i < MAX_PER_HOUR - 2; i++) await deps.db.insertInto('call_logs').values({ ...row, id: `i${i}`, request_id: `i${i}`, namespace: INSIGHTS_NAMESPACE, time: now - 1000 }).execute()
  const answers = await Promise.all(Array.from({ length: 5 }, () => c.post('/insights/report', { filter: {} })))
  // Two slots are left, so at most two pass. On Postgres the five run truly in parallel and may all
  // see each other's reserved rows, so fewer can pass: refusing too many is the safe side.
  const passed = answers.filter((r) => r.status === 200).length
  expect(passed).toBeLessThanOrEqual(2)
  expect(answers.filter((r) => r.status === 429)).toHaveLength(5 - passed)
  expect(p.sent).toHaveLength(passed)
  // The refused ones left no row; each call that passed filled the row written before it.
  const mine = (await rows()).filter((r) => r.purpose === 'report')
  expect(mine.map((r) => r.status)).toEqual(Array(passed).fill('ok'))
  expect(mine.every((r) => r.model === 'openrouter/anthropic/claude-haiku-5.5' && r.attempt_count === 1)).toBe(true)
})
