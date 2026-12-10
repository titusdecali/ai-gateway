import { afterEach, expect, test, vi } from 'vitest'
import { parseNative } from '../src/envelope'
import { handleCall, type Deps } from '../src/pipeline'
import { createRule, setJudgeSettings, setRulesEnabled } from '../src/rules/admin'
import { RULES_NAMESPACE, testRules } from '../src/rules/run'
import type { JudgeSettings, NewRule } from '../src/rules/types'
import { fixture, makeDeps, model, seed } from './helpers'

afterEach(() => { vi.restoreAllMocks() })

const HAIKU = 'openrouter/anthropic/claude-haiku-5.5'
const OPUS = 'openrouter/anthropic/claude-opus-5.5'
const JUDGE = 'openrouter/judge/small'
const SECOND = 'openrouter/judge/second'

const envelope = (over: Record<string, unknown> = {}) => ({
  envelope_version: '1', namespace: 'billing.invoice-summary', tier: 'cheapest', request_id: crypto.randomUUID(),
  purpose: 'Summarize one invoice', input: { messages: [{ role: 'user', content: 'Please summarize this invoice.' }] }, ...over,
})
const run = (deps: Deps, token: string, body: unknown) => handleCall(deps, `Bearer ${token}`, () => parseNative(body), 'native')
const rule = (over: Partial<NewRule>): NewRule => ({ name: 'Rule', enabled: true, scopeNamespace: null, kind: 'detect_card', settings: {}, action: 'block', ...over })
const logs = (deps: Deps) => deps.db.selectFrom('call_logs').selectAll().orderBy('time').orderBy('namespace').execute()
const mainLog = async (deps: Deps) => (await logs(deps)).find((r) => r.namespace !== RULES_NAMESPACE)!
const judgeLogs = async (deps: Deps) => (await logs(deps)).filter((r) => r.namespace === RULES_NAMESPACE)

type JudgeReply = Record<string, { breaks_rule: boolean; confidence: number }> | 'timeout' | 'garbage'
/**
 * One fake fetch for both kinds of call. A request whose model is a judge model gets the next
 * judge reply for that model. Any other request gets the normal chat fixture.
 */
function fakeFetch(judge: Record<string, JudgeReply[]> = {}) {
  const calls: { model: string; body: Record<string, any> }[] = []
  const fetchFn = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string) as Record<string, any>
    calls.push({ model: body.model, body })
    const replies = judge[body.model]
    if (!replies) return new Response(fixture('openrouter-chat.json'), { status: 200 })
    const reply = replies.shift()
    if (reply === undefined) throw new Error(`no judge reply left for ${body.model}`)
    if (reply === 'timeout') throw new DOMException('timed out', 'TimeoutError')
    const content = reply === 'garbage' ? 'not json' : JSON.stringify(reply)
    return new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }], usage: { prompt_tokens: 200, completion_tokens: 20 } }), { status: 200 })
  }) as unknown as typeof fetch
  return { fetchFn, calls }
}

async function setup(judge: Record<string, JudgeReply[]> = {}, on = true) {
  const f = fakeFetch(judge)
  const ctx = await makeDeps(f.fetchFn)
  const s = await seed(ctx.deps)
  await ctx.deps.db.insertInto('catalog_models').values([
    model(JUDGE, { input_price: 0.1, output_price: 0.5, quality: 1, speed: 1 }),
    model(SECOND, { input_price: 0.2, output_price: 1, quality: 1, speed: 1 }),
  ]).execute()
  // The judge models cost less than the seeded ones, so pin tier `cheapest` to the seeded haiku model.
  await ctx.deps.db.insertInto('tier_settings').values({ namespace: '*', tier: 'cheapest', pinned_model: HAIKU, fallback_models: JSON.stringify([OPUS]), updated_at: 1 }).execute()
  if (on) await setRulesEnabled(ctx.deps.db, true, 1)
  return { ...ctx, ...s, calls: f.calls }
}
const judgeOn = (deps: Deps, over: Partial<JudgeSettings> = {}) =>
  setJudgeSettings(deps.db, { adapter: 'chat', model: JUDGE, secondModel: null, low: 0.35, high: 0.65, timeoutMs: 2000, onFailure: 'flag', ...over }, 1)
const judged = (name: string, text: string, over: Partial<NewRule> = {}) => rule({ name, kind: 'judged', settings: { rule: text }, ...over })
const blockedBody = (name: string) => ({ error: { code: 'rule_blocked', message: `Blocked by rule '${name}'`, fix: 'Change the request, or ask an admin about this rule at /admin/rules' } })

test('rule block off: rules are not checked and no judge is asked', async () => {
  const { deps, token, calls } = await setup({}, false)
  await createRule(deps.db, rule({ kind: 'require_purpose' }), 1)
  await createRule(deps.db, judged('Legal', 'No legal advice.'), 1)
  await judgeOn(deps)
  const res = await run(deps, token, envelope({ purpose: undefined }))
  expect(res.status).toBe(200)
  expect(calls.map((c) => c.model)).toEqual(['anthropic/claude-haiku-5.5'])
  expect((await mainLog(deps)).rule_hits).toBeNull()
  expect(await judgeLogs(deps)).toEqual([])
})

test.each<[string, Partial<NewRule>, Record<string, unknown>]>([
  ['deny_pattern', { kind: 'deny_pattern', settings: { pattern: 'secret project', flags: 'i' } }, { input: { messages: [{ role: 'user', content: 'Tell me about the SECRET PROJECT.' }] } }],
  ['detect_card', { kind: 'detect_card', settings: {} }, { input: { messages: [{ role: 'user', content: 'My card is 4242 4242 4242 4242.' }] } }],
  ['detect_api_key', { kind: 'detect_api_key', settings: {} }, { input: { messages: [{ role: 'user', content: `Use sk-${'a'.repeat(30)} here.` }] } }],
  ['require_purpose', { kind: 'require_purpose', settings: {} }, { purpose: undefined }],
  ['max_input_tokens', { kind: 'max_input_tokens', settings: { limit: 5 } }, {}],
  ['max_output_tokens', { kind: 'max_output_tokens', settings: { limit: 100 } }, { input: { messages: [{ role: 'user', content: 'hi' }], max_output_tokens: 101 } }],
])('a %s rule blocks the call before any provider is called', async (kind, over, env) => {
  const { deps, token, calls } = await setup()
  const id = await createRule(deps.db, rule({ name: 'My rule', ...over }), 1)
  const res = await run(deps, token, envelope(env))
  expect(res.status).toBe(403)
  expect(await res.json()).toEqual(blockedBody('My rule'))
  expect(calls).toEqual([])
  const row = await mainLog(deps)
  expect(row).toMatchObject({ status: 'rejected', error_code: 'rule_blocked', rule_id: id, cost_usd: 0 })
  expect(JSON.parse(row.rule_hits!)).toEqual([{ rule_id: id, kind, action: 'block' }])
})

test('the error and the log row never hold the pattern or the matched text', async () => {
  const { deps, token } = await setup()
  await createRule(deps.db, rule({ name: 'Cards', kind: 'detect_card' }), 1)
  await createRule(deps.db, rule({ name: 'Words', kind: 'deny_pattern', settings: { pattern: 'zebra-codename', flags: '' } }), 1)
  const res = await run(deps, token, envelope({ purpose: null, input: { messages: [{ role: 'user', content: 'zebra-codename' }] } }))
  const text = JSON.stringify(await res.json()) + JSON.stringify(await mainLog(deps))
  expect(text).not.toContain('zebra-codename')
})

test('action flag lets the call through and records the hit', async () => {
  const { deps, token } = await setup()
  const id = await createRule(deps.db, rule({ kind: 'detect_card', action: 'flag' }), 1)
  const res = await run(deps, token, envelope({ input: { messages: [{ role: 'user', content: 'card 4242424242424242' }] } }))
  expect(res.status).toBe(200)
  const row = await mainLog(deps)
  expect(row).toMatchObject({ status: 'ok', rule_id: null })
  expect(JSON.parse(row.rule_hits!)).toEqual([{ rule_id: id, kind: 'detect_card', action: 'flag' }])
})

test('scope: a prefix covers a child namespace and not a sibling; a disabled rule is ignored', async () => {
  const { deps, token } = await setup()
  await deps.db.insertInto('namespaces').values({ name: 'billing2.x', created_at: 1, log_text: 0, text_retention_days: null }).execute()
  await deps.db.updateTable('gateway_tokens').set({ allowed_namespaces: '["*"]' }).execute()
  await createRule(deps.db, rule({ kind: 'require_purpose', scopeNamespace: 'billing' }), 1)
  await createRule(deps.db, rule({ kind: 'require_purpose', enabled: false }), 1)
  expect((await run(deps, token, envelope({ purpose: undefined }))).status).toBe(403)
  expect((await run(deps, token, envelope({ purpose: undefined, namespace: 'billing2.x' }))).status).toBe(200)
})

test('rules run in position order: the first blocking rule names the error', async () => {
  const { deps, token } = await setup()
  await createRule(deps.db, rule({ name: 'Flag first', kind: 'require_purpose', action: 'flag' }), 1)
  await createRule(deps.db, rule({ name: 'Second', kind: 'detect_card' }), 1)
  await createRule(deps.db, rule({ name: 'Third', kind: 'require_purpose' }), 1)
  const res = await run(deps, token, envelope({ purpose: undefined, input: { messages: [{ role: 'user', content: '4242424242424242' }] } }))
  expect(await res.json()).toEqual(blockedBody('Second'))
  expect(JSON.parse((await mainLog(deps)).rule_hits!).map((h: any) => h.kind + ':' + h.action)).toEqual(['require_purpose:flag', 'detect_card:block'])
})

test('deny_models removes the first candidate and the next model answers', async () => {
  const { deps, token, calls } = await setup()
  const id = await createRule(deps.db, rule({ kind: 'deny_models', settings: { models: [HAIKU] } }), 1)
  const res = await run(deps, token, envelope())
  expect(res.status).toBe(200)
  expect((await res.json() as any).model).toBe(OPUS)
  expect(calls.map((c) => c.model)).toEqual(['anthropic/claude-opus-5.5'])
  expect(JSON.parse((await mainLog(deps)).rule_hits!)).toEqual([{ rule_id: id, kind: 'deny_models', action: 'block' }])
})

test('allow_models that leaves no candidate blocks the call, and the request_id can be used again', async () => {
  const { deps, token } = await setup()
  const id = await createRule(deps.db, rule({ name: 'Only X', kind: 'allow_models', settings: { models: ['openrouter/none'] } }), 1)
  const body = envelope()
  const res = await run(deps, token, body)
  expect(await res.json()).toEqual(blockedBody('Only X'))
  await deps.db.updateTable('rules').set({ enabled: 0 }).where('id', '=', id).execute()
  expect((await run(deps, token, body)).status).toBe(200)
})

test('a missing output limit is set to the lowest max_output_tokens rule in scope', async () => {
  const { deps, token, calls } = await setup()
  await createRule(deps.db, rule({ kind: 'max_output_tokens', settings: { limit: 300 } }), 1)
  await createRule(deps.db, rule({ kind: 'max_output_tokens', settings: { limit: 200 } }), 1)
  expect((await run(deps, token, envelope())).status).toBe(200)
  expect(calls[0]!.body.max_completion_tokens).toBe(200)
})

test('a judged rule that is broken blocks the call, and the judge call is logged with its cost', async () => {
  const { deps, token, calls, userId, tokenId } = await setup({ 'judge/small': [{ r: { breaks_rule: true, confidence: 0.9 } }] })
  const id = await createRule(deps.db, judged('No legal advice', 'The text must not ask for legal advice.'), 1)
  calls.length = 0
  await judgeOn(deps)
  // The judge answers under the rule id, so set the reply key to the real id.
  const f = fakeFetch({ 'judge/small': [{ [id]: { breaks_rule: true, confidence: 0.9 } }] })
  deps.fetch = f.fetchFn
  const res = await run(deps, token, envelope())
  expect(res.status).toBe(403)
  expect(await res.json()).toEqual(blockedBody('No legal advice'))
  expect(f.calls.map((c) => c.model)).toEqual(['judge/small'])
  const row = await mainLog(deps)
  expect(row).toMatchObject({ status: 'rejected', error_code: 'rule_blocked', rule_id: id })
  expect(JSON.parse(row.rule_hits!)).toEqual([{ rule_id: id, kind: 'judged', action: 'block', p_yes: 0.9 }])
  const j = await judgeLogs(deps)
  expect(j).toHaveLength(1)
  expect(j[0]).toMatchObject({
    namespace: RULES_NAMESPACE, status: 'ok', actor_type: 'human', actor_id: userId, token_id: tokenId, request_id: null, tier: null,
    provider: 'openrouter', model: JUDGE, input_tokens: 200, output_tokens: 20, cost_source: 'computed',
  })
  expect(j[0]!.cost_usd).toBeCloseTo((200 * 0.1 + 20 * 0.5) / 1_000_000, 12)
  expect(JSON.parse(j[0]!.metadata!)).toEqual({ for_log: row.id, rules: [id] })
})

/** Creates judged rules, then a fake fetch whose judge replies are keyed by the real rule ids. */
async function withJudged(names: string[], replies: (ids: string[]) => Record<string, JudgeReply[]>, settings: Partial<JudgeSettings> = {}, ruleOver: Partial<NewRule> = {}) {
  const ctx = await setup()
  const ids: string[] = []
  for (const n of names) ids.push(await createRule(ctx.deps.db, judged(n, `Rule text for ${n}.`, ruleOver), 1))
  await judgeOn(ctx.deps, settings)
  const f = fakeFetch(replies(ids))
  ctx.deps.fetch = f.fetchFn
  return { ...ctx, ids, calls: f.calls }
}

test('a judged rule that is not broken lets the call through with one judge row', async () => {
  const { deps, token, calls } = await withJudged(['A'], ([a]) => ({ 'judge/small': [{ [a!]: { breaks_rule: false, confidence: 0.9 } }] }))
  expect((await run(deps, token, envelope())).status).toBe(200)
  expect(calls.map((c) => c.model)).toEqual(['judge/small', 'anthropic/claude-haiku-5.5'])
  expect((await mainLog(deps)).rule_hits).toBeNull()
  expect(await judgeLogs(deps)).toHaveLength(1)
})

test('three judged rules are asked in one judge request', async () => {
  const { deps, token, calls, ids } = await withJudged(['A', 'B', 'C'], (ids) => ({ 'judge/small': [Object.fromEntries(ids.map((id) => [id, { breaks_rule: false, confidence: 0.95 }]))] }))
  expect((await run(deps, token, envelope())).status).toBe(200)
  expect(calls.filter((c) => c.model === 'judge/small')).toHaveLength(1)
  for (const id of ids) expect(calls[0]!.body.messages[1].content).toContain(id)
})

test('an unsure answer goes to the second judge, which can block', async () => {
  const { deps, token, calls, ids } = await withJudged(['A'], ([a]) => ({
    'judge/small': [{ [a!]: { breaks_rule: true, confidence: 0.5 } }],
    'judge/second': [{ [a!]: { breaks_rule: true, confidence: 0.8 } }],
  }), { secondModel: SECOND })
  const res = await run(deps, token, envelope())
  expect(res.status).toBe(403)
  expect(calls.map((c) => c.model)).toEqual(['judge/small', 'judge/second'])
  expect(JSON.parse((await mainLog(deps)).rule_hits!)).toEqual([{ rule_id: ids[0], kind: 'judged', action: 'block', p_yes: 0.8 }])
  expect((await judgeLogs(deps)).map((r) => r.model).sort()).toEqual([JUDGE, SECOND].sort())
})

test('an unsure answer with a second judge that says no lets the call through with no hit', async () => {
  const { deps, token } = await withJudged(['A'], ([a]) => ({
    'judge/small': [{ [a!]: { breaks_rule: true, confidence: 0.5 } }],
    'judge/second': [{ [a!]: { breaks_rule: false, confidence: 0.9 } }],
  }), { secondModel: SECOND })
  expect((await run(deps, token, envelope())).status).toBe(200)
  expect((await mainLog(deps)).rule_hits).toBeNull()
})

test('an unsure answer with no second judge never blocks: the call passes with a flag', async () => {
  const { deps, token, ids } = await withJudged(['A'], ([a]) => ({ 'judge/small': [{ [a!]: { breaks_rule: true, confidence: 0.5 } }] }))
  expect((await run(deps, token, envelope())).status).toBe(200)
  expect(JSON.parse((await mainLog(deps)).rule_hits!)).toEqual([{ rule_id: ids[0], kind: 'judged', action: 'flag', p_yes: 0.5, note: 'unsure' }])
})

test('a judged rule with action flag that is broken records the hit and lets the call through', async () => {
  const { deps, token, ids } = await withJudged(['A'], ([a]) => ({ 'judge/small': [{ [a!]: { breaks_rule: true, confidence: 0.99 } }] }), {}, { action: 'flag' })
  expect((await run(deps, token, envelope())).status).toBe(200)
  expect(JSON.parse((await mainLog(deps)).rule_hits!)).toEqual([{ rule_id: ids[0], kind: 'judged', action: 'flag', p_yes: 0.99 }])
})

test('judge timeout with onFailure flag: the call passes and the failure is recorded', async () => {
  const { deps, token } = await withJudged(['A'], () => ({ 'judge/small': ['timeout'] }))
  expect((await run(deps, token, envelope())).status).toBe(200)
  expect(JSON.parse((await mainLog(deps)).rule_hits!)).toEqual([{ rule_id: 'judge', kind: 'judge', action: 'flag', note: 'judge_failed: timeout' }])
  expect((await judgeLogs(deps))[0]).toMatchObject({ status: 'failed', cost_usd: 0 })
})

test('a timed-out judge call marks the attempt with mayHaveBilled', async () => {
  const { deps, token } = await withJudged(['A'], () => ({ 'judge/small': ['timeout'] }))
  await run(deps, token, envelope())
  const j = await judgeLogs(deps)
  expect(JSON.parse(j[0]!.attempts!)[0]).toMatchObject({ status: 0, error: 'timeout', mayHaveBilled: true })
})

test('judge failure with onFailure block: the call is blocked with the could-not-run text', async () => {
  const { deps, token, calls } = await withJudged(['A'], () => ({ 'judge/small': ['garbage'] }), { onFailure: 'block' })
  const res = await run(deps, token, envelope())
  expect(res.status).toBe(403)
  expect(await res.json()).toEqual({ error: { code: 'rule_blocked', message: 'Blocked: the rule check could not run.', fix: 'Try again. If it keeps failing, ask an admin to check the judge model at /admin/rules.' } })
  expect(calls.map((c) => c.model)).toEqual(['judge/small'])
  const row = await mainLog(deps)
  expect(row).toMatchObject({ status: 'rejected', error_code: 'rule_blocked', rule_id: null })
  expect(JSON.parse(row.rule_hits!)).toEqual([{ rule_id: 'judge', kind: 'judge', action: 'block', note: 'judge_failed: bad answer' }])
})

test('no judge model: judged rules are skipped, the call is flagged, and nothing is spent', async () => {
  const { deps, token, calls } = await setup()
  await createRule(deps.db, judged('A', 'Rule A.'), 1)
  calls.length = 0
  expect((await run(deps, token, envelope())).status).toBe(200)
  expect(calls.map((c) => c.model)).toEqual(['anthropic/claude-haiku-5.5'])
  expect(JSON.parse((await mainLog(deps)).rule_hits!)).toEqual([{ rule_id: 'judge', kind: 'judge', action: 'flag', note: 'judge_not_configured' }])
  expect(await judgeLogs(deps)).toEqual([])
})

test('a judge model that is no longer active is a judge failure (flag by default)', async () => {
  const { deps, token } = await withJudged(['A'], () => ({}))
  await deps.db.updateTable('catalog_models').set({ status: 'pending' }).where('id', '=', JUDGE).execute()
  expect((await run(deps, token, envelope())).status).toBe(200)
  expect(JSON.parse((await mainLog(deps)).rule_hits!)[0]).toMatchObject({ action: 'flag', note: 'judge_failed: unavailable' })
})

test('an anthropic judge model is never called and the outcome follows onFailure (flag by default)', async () => {
  const ctx = await setup()
  await createRule(ctx.deps.db, judged('A', 'Rule text for A.'), 1)
  await judgeOn(ctx.deps)
  // Set the judge model provider to anthropic so judgeFor returns null.
  await ctx.deps.db.updateTable('catalog_models').set({ provider: 'anthropic' }).where('id', '=', JUDGE).execute()
  const f = fakeFetch({})
  ctx.deps.fetch = f.fetchFn
  expect((await run(ctx.deps, ctx.token, envelope())).status).toBe(200)
  // No call to the anthropic judge model.
  expect(f.calls.filter((c) => c.model === 'judge/small')).toHaveLength(0)
  expect(JSON.parse((await mainLog(ctx.deps)).rule_hits!)).toEqual([{ rule_id: 'judge', kind: 'judge', action: 'flag', note: 'judge_failed: unavailable' }])
})

test('a fixed rule that blocks stops the check before the judge is asked', async () => {
  const { deps, token, calls } = await withJudged(['A'], () => ({}))
  await createRule(deps.db, rule({ name: 'Purpose', kind: 'require_purpose' }), 1)
  const res = await run(deps, token, envelope({ purpose: undefined }))
  expect(await res.json()).toEqual(blockedBody('Purpose'))
  expect(calls).toEqual([])
})

test('a long prompt is cut for the judge and the hit says so', async () => {
  const { deps, token, calls, ids } = await withJudged(['A'], ([a]) => ({ 'judge/small': [{ [a!]: { breaks_rule: true, confidence: 0.9 } }] }), {}, { action: 'flag' })
  // The judge model has a 1,000-token window: 3,200 characters of prompt fit.
  await deps.db.updateTable('catalog_models').set({ context_window: 1000 }).where('id', '=', JUDGE).execute()
  const messages = [{ role: 'user', content: 'OLDEST ' + 'x'.repeat(4000) }, { role: 'assistant', content: 'ok' }, { role: 'user', content: 'NEWEST question' }]
  expect((await run(deps, token, envelope({ input: { messages } }))).status).toBe(200)
  const sent = calls[0]!.body.messages[1].content as string
  expect(sent).toContain('NEWEST question')
  expect(sent).not.toContain('OLDEST')
  expect(JSON.parse((await mainLog(deps)).rule_hits!)).toEqual([{ rule_id: ids[0], kind: 'judged', action: 'flag', p_yes: 0.9, note: 'truncated' }])
})

test('a caller cannot use a namespace under gateway', async () => {
  const { deps, token } = await setup()
  await deps.db.insertInto('namespaces').values({ name: RULES_NAMESPACE, created_at: 1, log_text: 0, text_retention_days: null }).execute()
  await deps.db.updateTable('gateway_tokens').set({ allowed_namespaces: '["*"]' }).execute()
  const res = await run(deps, token, envelope({ namespace: RULES_NAMESPACE }))
  expect(res.status).toBe(400)
  expect((await res.json() as any).error.code).toBe('namespace_not_registered')
})

test('testRules reports hits, the blocking rule, and the time, and writes no row for the tested call', async () => {
  const { deps } = await setup()
  const flag = await createRule(deps.db, rule({ name: 'Flag', kind: 'require_purpose', action: 'flag' }), 1)
  const block = await createRule(deps.db, rule({ name: 'Cards', kind: 'detect_card' }), 1)
  const out = await testRules(deps, { namespace: 'billing.invoice-summary', model: HAIKU, purpose: null, messages: [{ role: 'user', content: '4242 4242 4242 4242' }], maxOutputTokens: null })
  expect(out.hits).toEqual([{ rule_id: flag, kind: 'require_purpose', action: 'flag' }, { rule_id: block, kind: 'detect_card', action: 'block' }])
  expect(out.blockedBy).toBe(block)
  expect(out.ms).toBeGreaterThanOrEqual(0)
  expect(await logs(deps)).toEqual([])
  const clean = await testRules(deps, { namespace: 'billing.invoice-summary', model: HAIKU, purpose: 'x', messages: [{ role: 'user', content: 'hi' }], maxOutputTokens: null })
  expect(clean).toMatchObject({ hits: [], blockedBy: null })
})

test('testRules runs the rules even when the rule block is off, so an admin can try rules first', async () => {
  const { deps } = await setup({}, false)
  const id = await createRule(deps.db, rule({ kind: 'detect_card' }), 1)
  const out = await testRules(deps, { namespace: 'billing.invoice-summary', model: HAIKU, purpose: 'x', messages: [{ role: 'user', content: '4242424242424242' }], maxOutputTokens: null })
  expect(out.blockedBy).toBe(id)
})
