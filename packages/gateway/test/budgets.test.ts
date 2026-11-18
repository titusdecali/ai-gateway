import { expect, test } from 'vitest'
import type { CallStatus, Db } from '../src/db/types'
import { parseNative } from '../src/envelope'
import { newLogDraft, writeLog } from '../src/logs'
import { handleCall, type Deps } from '../src/pipeline'
import { PROVIDERS } from '../src/providers'
import type { ProviderAdapter } from '../src/providers/types'
import { createToken } from '../src/tokens'
import { fixture, makeDeps, model, seed } from './helpers'

// The fixed clock starts at 2023-11-14T22:13:20Z.
const DAY_START = Date.parse('2023-11-14T00:00:00Z')
const YESTERDAY = Date.parse('2023-11-13T12:00:00Z')
const LAST_MONTH = Date.parse('2023-10-20T12:00:00Z')
const HAIKU = 'openrouter/anthropic/claude-haiku-5.5'
const OPUS = 'openrouter/anthropic/claude-opus-5.5'

function makeFetch() {
  const calls = { n: 0 }
  const f = (async () => { calls.n++; return new Response(fixture('openrouter-chat.json'), { status: 200 }) }) as unknown as typeof fetch
  return { f, calls }
}
const envelope = (over: Record<string, unknown> = {}) => ({
  envelope_version: '1', namespace: 'billing.invoice-summary', tier: 'fast-cheap', request_id: crypto.randomUUID(),
  purpose: 'Summarize one invoice', input: { messages: [{ role: 'user', content: 'hi' }] }, metadata: null, ...over,
})
const run = (deps: Deps, token: string, body: unknown) =>
  handleCall(deps, `Bearer ${token}`, () => parseNative(body), 'native')
const logs = (deps: Deps) => deps.db.selectFrom('call_logs').selectAll().orderBy('time').execute()

interface RowOver {
  time?: number; status?: CallStatus; namespace?: string; actor_id?: string; owner_id?: string | null
  token_id?: string; provider?: string; model?: string; cost_usd?: number
}
async function addRow(db: Db, over: RowOver) {
  const draft = { ...newLogDraft(over.time ?? 1_700_000_000_000), status: 'ok' as CallStatus }
  Object.assign(draft, { namespace: 'billing.invoice-summary', provider: 'openrouter', model: HAIKU, cost_usd: 0, ...over })
  await writeLog(db, draft, draft.time)
}

async function addRule(db: Db, over: Partial<{
  kind: 'alert' | 'cap'; scope_type: string; scope_value: string | null; metric: string; time_window: string
  threshold: number; enabled: number
}>) {
  await db.insertInto('alert_rules').values({
    id: crypto.randomUUID(), name: 'rule', kind: 'cap', scope_type: 'all', scope_value: null, metric: 'spend',
    time_window: 'day', threshold: 10, recipients: '[]', notify_owner: 0, enabled: 1, created_at: 0, ...over,
  } as never).execute()
}

async function setup(over: Parameters<typeof createToken>[1] = { label: 't', actorType: 'human', actorId: 'u1', allowedNamespaces: ['billing.*'] }) {
  const { f, calls } = makeFetch()
  const m = await makeDeps(f)
  const { token: seeded, tokenId: seededId } = await seed(m.deps)
  const created = await createToken(m.deps.db, over, m.deps.now())
  return { ...m, calls, token: created.token, tokenId: created.id, seeded, seededId }
}

test('a token daily cap that is reached gives 429 budget_exceeded, logs a rejected row, and calls no provider', async () => {
  const { deps, calls, token, tokenId } = await setup({ label: 't', actorType: 'human', actorId: 'u1', allowedNamespaces: ['billing.*'], dailyCapUsd: 5 })
  await addRow(deps.db, { token_id: tokenId, cost_usd: 5, time: DAY_START + 1000 })
  const res = await run(deps, token, envelope())
  expect(res.status).toBe(429)
  const body = await res.json() as any
  expect(body.error.code).toBe('budget_exceeded')
  expect(calls.n).toBe(0)
  const rows = await logs(deps)
  const last = rows[rows.length - 1]!
  expect(last).toMatchObject({ status: 'rejected', error_code: 'budget_exceeded', token_id: tokenId })
})

test('a token just under its daily cap still gets an answer', async () => {
  const { deps, token, tokenId } = await setup({ label: 't', actorType: 'human', actorId: 'u1', allowedNamespaces: ['billing.*'], dailyCapUsd: 5 })
  await addRow(deps.db, { token_id: tokenId, cost_usd: 4.99, time: DAY_START + 1000 })
  expect((await run(deps, token, envelope())).status).toBe(200)
})

test('yesterday does not count for the daily cap and does count for the monthly cap', async () => {
  const daily = await setup({ label: 't', actorType: 'human', actorId: 'u1', allowedNamespaces: ['billing.*'], dailyCapUsd: 5 })
  await addRow(daily.deps.db, { token_id: daily.tokenId, cost_usd: 50, time: YESTERDAY })
  expect((await run(daily.deps, daily.token, envelope())).status).toBe(200)

  const monthly = await setup({ label: 't', actorType: 'human', actorId: 'u1', allowedNamespaces: ['billing.*'], monthlyCapUsd: 5 })
  await addRow(monthly.deps.db, { token_id: monthly.tokenId, cost_usd: 50, time: YESTERDAY })
  const res = await run(monthly.deps, monthly.token, envelope())
  expect(res.status).toBe(429)
  expect((await res.json() as any).error.message).toContain('month')

  // Last month does not count for the monthly cap.
  const prior = await setup({ label: 't', actorType: 'human', actorId: 'u1', allowedNamespaces: ['billing.*'], monthlyCapUsd: 5 })
  await addRow(prior.deps.db, { token_id: prior.tokenId, cost_usd: 50, time: LAST_MONTH })
  expect((await run(prior.deps, prior.token, envelope())).status).toBe(200)
})

test('a cap rule on all blocks every call, with a reset time in the fix text and no amounts', async () => {
  const { deps, token } = await setup()
  await addRule(deps.db, { scope_type: 'all', threshold: 10 })
  await addRow(deps.db, { cost_usd: 10, time: DAY_START + 5 })
  const res = await run(deps, token, envelope())
  expect(res.status).toBe(429)
  const { error } = await res.json() as any
  expect(error.code).toBe('budget_exceeded')
  expect(error.message).toBe('The day budget for the whole business is used up.')
  expect(error.fix).toBe('It resets at 2023-11-15T00:00:00Z. An admin can raise the cap.')
  expect(error.message + error.fix).not.toMatch(/\$|10/)
})

test('a monthly rule resets at the first of next month', async () => {
  const { deps, token } = await setup()
  await addRule(deps.db, { scope_type: 'all', time_window: 'month', threshold: 10 })
  await addRow(deps.db, { cost_usd: 10, time: YESTERDAY })
  const { error } = await (await run(deps, token, envelope())).json() as any
  expect(error.fix).toContain('It resets at 2023-12-01T00:00:00Z.')
})

test('a namespace cap covers child namespaces, not a sibling or a name that only starts the same', async () => {
  const { deps, token } = await setup()
  await deps.db.insertInto('namespaces').values({ name: 'billing2', created_at: 0, log_text: 0, text_retention_days: null }).execute()
  // Spend in a child of "billing". The call is in billing.invoice-summary, also a child.
  await addRule(deps.db, { scope_type: 'namespace', scope_value: 'billing', threshold: 10 })
  await addRow(deps.db, { namespace: 'billing.a.b', cost_usd: 10, time: DAY_START + 5 })
  const hit = await run(deps, token, envelope())
  expect(hit.status).toBe(429)
  expect((await hit.json() as any).error.message).toBe('The day budget for namespace "billing" is used up.')
})

test('a namespace cap on a sibling prefix does not block', async () => {
  const { deps, token } = await setup()
  // "billing.invoice" must not cover "billing.invoice-summary".
  await addRule(deps.db, { scope_type: 'namespace', scope_value: 'billing.invoice', threshold: 10 })
  await addRow(deps.db, { namespace: 'billing.invoice-summary', cost_usd: 10, time: DAY_START + 5 })
  expect((await run(deps, token, envelope())).status).toBe(200)
})

test('a namespace cap on "billing" does not count spend in "billing2"', async () => {
  const { deps, token } = await setup()
  await addRule(deps.db, { scope_type: 'namespace', scope_value: 'billing', threshold: 10 })
  await addRow(deps.db, { namespace: 'billing2', cost_usd: 99, time: DAY_START + 5 })
  expect((await run(deps, token, envelope())).status).toBe(200)
})

test('a namespace cap on another namespace does not block', async () => {
  const { deps, token } = await setup()
  await addRule(deps.db, { scope_type: 'namespace', scope_value: 'billing2', threshold: 10 })
  await addRow(deps.db, { namespace: 'billing2', cost_usd: 99, time: DAY_START + 5 })
  expect((await run(deps, token, envelope())).status).toBe(200)
})

test('a namespace cap with * checks this call\'s namespace', async () => {
  const { deps, token } = await setup()
  await deps.db.insertInto('namespaces').values({ name: 'billing.other', created_at: 0, log_text: 0, text_retention_days: null }).execute()
  await addRule(deps.db, { scope_type: 'namespace', scope_value: '*', threshold: 10 })
  await addRow(deps.db, { namespace: 'billing.other', cost_usd: 10, time: DAY_START + 5 })
  expect((await run(deps, token, envelope())).status).toBe(200)
  expect((await run(deps, token, envelope({ namespace: 'billing.other' }))).status).toBe(429)
})

test('an actor cap with * blocks the actor that is over and not one that is under', async () => {
  const { deps, token } = await setup({ label: 'a', actorType: 'agent', actorId: 'ci-bot', ownerId: 'u1', allowedNamespaces: ['*'] })
  const other = await createToken(deps.db, { label: 'b', actorType: 'agent', actorId: 'other-bot', ownerId: 'u1', allowedNamespaces: ['*'] }, deps.now())
  await addRule(deps.db, { scope_type: 'actor', scope_value: '*', threshold: 10 })
  await addRow(deps.db, { actor_id: 'ci-bot', owner_id: 'u1', cost_usd: 10, time: DAY_START + 5 })
  await addRow(deps.db, { actor_id: 'other-bot', owner_id: 'u1', cost_usd: 2, time: DAY_START + 5 })
  const res = await run(deps, token, envelope())
  expect(res.status).toBe(429)
  expect((await res.json() as any).error.message).toBe('The day budget for actor "ci-bot" is used up.')
  expect((await run(deps, other.token, envelope())).status).toBe(200)
})

test('an actor cap with a name blocks that actor only', async () => {
  const { deps, token } = await setup({ label: 'a', actorType: 'agent', actorId: 'ci-bot', ownerId: 'u1', allowedNamespaces: ['*'] })
  await addRule(deps.db, { scope_type: 'actor', scope_value: 'someone-else', threshold: 10 })
  await addRow(deps.db, { actor_id: 'someone-else', cost_usd: 99, time: DAY_START + 5 })
  expect((await run(deps, token, envelope())).status).toBe(200)
})

test('an owner cap blocks an agent token owned by that user', async () => {
  const { deps, token } = await setup({ label: 'a', actorType: 'agent', actorId: 'ci-bot', ownerId: 'u1', allowedNamespaces: ['*'] })
  await addRule(deps.db, { scope_type: 'owner', scope_value: 'u1', threshold: 10 })
  await addRow(deps.db, { actor_id: 'ci-bot', owner_id: 'u1', cost_usd: 10, time: DAY_START + 5 })
  const res = await run(deps, token, envelope())
  expect(res.status).toBe(429)
  expect((await res.json() as any).error.message).toBe('The day budget for owner "u1" is used up.')
})

test('an owner cap for a human token uses the actor id, and counts the human\'s own calls', async () => {
  const { deps, token } = await setup()
  await addRule(deps.db, { scope_type: 'owner', scope_value: 'u1', threshold: 10 })
  // A human call has no owner_id. An agent of u1 has owner_id u1.
  await addRow(deps.db, { actor_id: 'u1', owner_id: null, cost_usd: 6, time: DAY_START + 5 })
  expect((await run(deps, token, envelope())).status).toBe(200)
  await addRow(deps.db, { actor_id: 'ci-bot', owner_id: 'u1', cost_usd: 4, time: DAY_START + 6 })
  expect((await run(deps, token, envelope())).status).toBe(429)
})

test('an owner cap with * checks the owner of this token', async () => {
  const { deps, token } = await setup({ label: 'a', actorType: 'agent', actorId: 'ci-bot', ownerId: 'u1', allowedNamespaces: ['*'] })
  await addRule(deps.db, { scope_type: 'owner', scope_value: '*', threshold: 10 })
  await addRow(deps.db, { actor_id: 'x', owner_id: 'u2', cost_usd: 99, time: DAY_START + 5 })
  expect((await run(deps, token, envelope())).status).toBe(200)
  await addRow(deps.db, { actor_id: 'x', owner_id: 'u1', cost_usd: 10, time: DAY_START + 6 })
  expect((await run(deps, token, envelope())).status).toBe(429)
})

test('a disabled cap rule is ignored', async () => {
  const { deps, token } = await setup()
  await addRule(deps.db, { scope_type: 'all', threshold: 10, enabled: 0 })
  await addRow(deps.db, { cost_usd: 99, time: DAY_START + 5 })
  expect((await run(deps, token, envelope())).status).toBe(200)
})

test('an alert rule never blocks', async () => {
  const { deps, token } = await setup()
  await addRule(deps.db, { kind: 'alert', scope_type: 'all', threshold: 10 })
  await addRow(deps.db, { cost_usd: 99, time: DAY_START + 5 })
  expect((await run(deps, token, envelope())).status).toBe(200)
})

test('a calls cap counts calls, and a rejected row is not a call', async () => {
  const { deps, token } = await setup()
  await addRule(deps.db, { scope_type: 'all', metric: 'calls', threshold: 3 })
  await addRow(deps.db, { time: DAY_START + 1 })
  await addRow(deps.db, { time: DAY_START + 2 })
  await addRow(deps.db, { time: DAY_START + 3, status: 'rejected' })
  expect((await run(deps, token, envelope())).status).toBe(200)
  // The answered call above is now the third counted call.
  const res = await run(deps, token, envelope())
  expect(res.status).toBe(429)
  expect((await res.json() as any).error.code).toBe('budget_exceeded')
})

test('a provider cap removes that provider\'s models and the call falls to another provider', async () => {
  const { deps, token, calls } = await setup()
  await deps.db.insertInto('catalog_models').values(model('other/cheap-1', { provider: 'other', provider_model_id: 'cheap-1' })).execute()
  const enc = (await deps.db.selectFrom('provider_keys').selectAll().executeTakeFirstOrThrow())
  await deps.db.insertInto('provider_keys').values({ ...enc, id: 'k2', provider: 'other', label: 'o' }).execute()
  const stub: ProviderAdapter = {
    id: 'other',
    call: async () => ({ kind: 'json', json: {}, text: 'ok', finishReason: 'stop', usage: { inputTokens: 1, outputTokens: 1, cachedTokens: 0, reportedCostUsd: 0 } }),
  }
  const withOther: Deps = { ...deps, providers: { ...PROVIDERS, other: stub } }
  await addRule(deps.db, { scope_type: 'provider', scope_value: 'openrouter', threshold: 10 })
  await addRow(deps.db, { provider: 'openrouter', cost_usd: 10, time: DAY_START + 5 })
  const res = await run(withOther, token, envelope())
  expect(res.status).toBe(200)
  expect((await res.json() as any).provider).toBe('other')
  expect(calls.n).toBe(0)
})

test('a provider cap under its limit does not remove anything', async () => {
  const { deps, token } = await setup()
  await addRule(deps.db, { scope_type: 'provider', scope_value: 'openrouter', threshold: 10 })
  await addRow(deps.db, { provider: 'openrouter', cost_usd: 9, time: DAY_START + 5 })
  expect((await run(deps, token, envelope())).status).toBe(200)
})

test('a model cap with no other candidate gives budget_exceeded, not no_model_available', async () => {
  const { deps, token, calls } = await setup()
  // Leave one active model, so the capped model is the only candidate.
  await deps.db.updateTable('catalog_models').set({ status: 'retired' }).where('id', '=', OPUS).execute()
  await addRule(deps.db, { scope_type: 'model', scope_value: HAIKU, threshold: 10 })
  await addRow(deps.db, { model: HAIKU, cost_usd: 10, time: DAY_START + 5 })
  const res = await run(deps, token, envelope())
  expect(res.status).toBe(429)
  const { error } = await res.json() as any
  expect(error.code).toBe('budget_exceeded')
  expect(error.message).toBe(`The day budget for model "${HAIKU}" is used up.`)
  expect(calls.n).toBe(0)
})

test('a pinned model whose cap is reached gives budget_exceeded', async () => {
  const { deps, token } = await setup()
  await addRule(deps.db, { scope_type: 'model', scope_value: OPUS, threshold: 10 })
  await addRow(deps.db, { model: OPUS, cost_usd: 10, time: DAY_START + 5 })
  const res = await run(deps, token, envelope({ tier: null, model: OPUS }))
  expect(res.status).toBe(429)
  expect((await res.json() as any).error.code).toBe('budget_exceeded')
})

test('a model cap leaves other models in the tier usable', async () => {
  const { deps, token } = await setup()
  await deps.db.insertInto('catalog_models').values(model('openrouter/other/lite-1', { input_price: 2 })).execute()
  await addRule(deps.db, { scope_type: 'model', scope_value: HAIKU, threshold: 10 })
  await addRow(deps.db, { model: HAIKU, cost_usd: 10, time: DAY_START + 5 })
  const res = await run(deps, token, envelope())
  expect(res.status).toBe(200)
  expect((await res.json() as any).model).toBe('openrouter/other/lite-1')
})

test('the request_id of a blocked call can be used again', async () => {
  const { deps, token } = await setup()
  await addRule(deps.db, { scope_type: 'all', threshold: 10 })
  await addRow(deps.db, { cost_usd: 10, time: DAY_START + 5 })
  const body = envelope()
  expect((await run(deps, token, body)).status).toBe(429)
  await deps.db.deleteFrom('alert_rules').execute()
  const again = await run(deps, token, body)
  expect(again.status).toBe(200)
})

test('with no token caps and no cap rules, a call is unaffected', async () => {
  const { deps, token } = await setup()
  await addRow(deps.db, { cost_usd: 1000, time: DAY_START + 5 })
  expect((await run(deps, token, envelope())).status).toBe(200)
})

test('a namespace * cap counts the exact namespace only, not its children', async () => {
  const { deps, token } = await setup()
  await addRule(deps.db, { scope_type: 'namespace', scope_value: '*', threshold: 10 })
  await addRow(deps.db, { namespace: 'billing.invoice-summary.x', cost_usd: 99, time: DAY_START + 5 })
  expect((await run(deps, token, envelope())).status).toBe(200)
  await addRow(deps.db, { namespace: 'billing.invoice-summary', cost_usd: 10, time: DAY_START + 6 })
  expect((await run(deps, token, envelope())).status).toBe(429)
})

test('when caps leave no model, the error names the cap that removed this call\'s first model', async () => {
  const { deps, token } = await setup()
  await deps.db.updateTable('catalog_models').set({ status: 'retired' }).where('id', '=', OPUS).execute()
  // An unrelated capped model (day window), and the provider that holds the only usable model (month window).
  await addRule(deps.db, { scope_type: 'model', scope_value: 'some/other-model', threshold: 1, time_window: 'day' })
  await addRule(deps.db, { scope_type: 'provider', scope_value: 'openrouter', threshold: 10, time_window: 'month' })
  await addRow(deps.db, { model: 'some/other-model', provider: 'x', cost_usd: 1, time: DAY_START + 5 })
  await addRow(deps.db, { provider: 'openrouter', cost_usd: 10, time: YESTERDAY })
  const { error } = await (await run(deps, token, envelope())).json() as any
  expect(error.message).toBe('The month budget for provider "openrouter" is used up.')
  expect(error.fix).toBe('It resets at 2023-12-01T00:00:00Z. An admin can raise the cap.')
})

test('an hour-window cap resets at the next full hour', async () => {
  const { deps, token } = await setup()
  await addRule(deps.db, { scope_type: 'all', time_window: 'hour', threshold: 10 })
  await addRow(deps.db, { cost_usd: 10, time: 1_700_000_000_000 - 1000 })
  const { error } = await (await run(deps, token, envelope())).json() as any
  expect(error.message).toBe('The hour budget for the whole business is used up.')
  expect(error.fix).toBe('It resets at 2023-11-14T23:00:00Z. An admin can raise the cap.')
})

test('a cap rule with threshold 0 or less is skipped as bad data', async () => {
  const { deps, token } = await setup()
  await addRule(deps.db, { scope_type: 'all', threshold: 0 })
  await addRule(deps.db, { scope_type: 'all', threshold: -5 })
  expect((await run(deps, token, envelope())).status).toBe(200)
})

test('a cap rule with a missing scope value is skipped as bad data', async () => {
  const { deps, token } = await setup()
  await deps.db.insertInto('catalog_models').values(model('other/cheap-1', { provider: 'other', provider_model_id: 'cheap-1' })).execute()
  for (const t of ['namespace', 'actor', 'owner', 'provider', 'model']) {
    await addRule(deps.db, { scope_type: t, scope_value: null, threshold: 1 })
  }
  await addRow(deps.db, { cost_usd: 99, time: DAY_START + 5 })
  expect((await run(deps, token, envelope())).status).toBe(200)
})
