// Dev use only. Sample data for looking at the dashboard: 60 days of calls at a freight forwarder,
// "Larkspur Freight", written through the gateway's own functions. Run it with `dev-seed.ts --demo`.
//
// What it holds:
// - 6 namespaces, 5 actors (2 people, and 3 agents owned by those 2 people), 4 models on 2 providers.
// - About 10,000 calls. Some fall back to the other provider, a few fail, a few are aborted.
// - An Anthropic outage 9 days ago: for three hours most Anthropic attempts answer 529, and calls fall back to OpenAI.
// - A daily cap on the agent outreach-drafter that is over its limit today. Calls after it was reached are rejected.
// - Three rules with hits: card numbers (block), API keys (flag), and a judged rule (flag) whose judge calls are logged.
//   The judge is openai/gpt-4.1-mini: the chat judge cannot call a model from the provider "anthropic" (routes-config.ts).
// - Two weeks of local coding-agent use that Mira's and Tomás's machines reported. It is kept apart and never counted in spend.
// Every figure comes from a seeded random generator, so two runs at the same time give the same rows.
import { evaluateRules } from '../src/alerts/evaluate'
import { createAlertRule } from '../src/alerts/rules'
import { createKey, createNamespace, createUser } from '../src/admin/access'
import { dayOf, storeLocalUsage, type LocalUsageInput } from '../src/admin/local-usage'
import { costOf } from '../src/cost'
import type { CallStatus, CatalogModelRow, Db } from '../src/db/types'
import { newLogDraft, writeLog, type Attempt, type LogDraft } from '../src/logs'
import type { Deps } from '../src/pipeline'
import { createRule, setJudgeSettings } from '../src/rules/admin'
import { RULES_NAMESPACE } from '../src/rules/run'
import type { RuleHit } from '../src/rules/types'
import { windowStart } from '../src/spend'
import { createToken } from '../src/tokens'

const DAY_MS = 86_400_000
const HOUR_MS = 3_600_000
// Twice the default 30-day view, so "vs previous" has a range to compare with.
const DAYS = 60
/** The demo is marked by this person. A second run stops when she exists. */
const MARKER_EMAIL = 'mira.okafor@larkspurfreight.com'

/** mulberry32: a small seeded generator, so the demo is the same on every run. */
function generator(seed: number) {
  let a = seed >>> 0
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
  }
  const between = (lo: number, hi: number) => lo + next() * (hi - lo)
  const int = (lo: number, hi: number) => Math.floor(between(lo, hi + 1))
  const chance = (p: number) => next() < p
  const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!
  return { next, between, int, chance, pick }
}

const MODELS = [
  { id: 'openai/gpt-4.1-mini', provider: 'openai', provider_model_id: 'gpt-4.1-mini', input_price: 0.4, output_price: 1.6, cached_input_price: 0.1, context_window: 1_047_576, quality: 62, speed: 82 },
  { id: 'openai/gpt-4.1', provider: 'openai', provider_model_id: 'gpt-4.1', input_price: 2, output_price: 8, cached_input_price: 0.5, context_window: 1_047_576, quality: 78, speed: 64 },
  { id: 'anthropic/claude-haiku-4-5', provider: 'anthropic', provider_model_id: 'claude-haiku-4-5', input_price: 1, output_price: 5, cached_input_price: 0.1, context_window: 200_000, quality: 70, speed: 88 },
  { id: 'anthropic/claude-sonnet-4-5', provider: 'anthropic', provider_model_id: 'claude-sonnet-4-5', input_price: 3, output_price: 15, cached_input_price: 0.3, context_window: 200_000, quality: 86, speed: 58 },
] as const
type ModelId = (typeof MODELS)[number]['id']

/** The judge for the judged rule. The chat judge speaks the OpenAI chat format, so not an anthropic model. */
const JUDGE_MODEL: ModelId = 'openai/gpt-4.1-mini'

const KEY_LABEL: Record<string, string> = { openai: 'openai-main', anthropic: 'anthropic-main' }

/** One kind of work: who sends it, how often, with what sizes, and which models answer. */
interface Workload {
  namespace: string
  actor: 'mira' | 'tomas' | 'ticket-triage' | 'invoice-reader' | 'outreach-drafter'
  tier: string | null
  /** The models in the order the gateway tries them. */
  route: ModelId[]
  perWeekday: number
  input: [number, number]; output: [number, number]
  /** Share of the input that hits the provider's prompt cache. */
  cached: number
  latency: [number, number]
  purpose: string
  requestId: (r: ReturnType<typeof generator>) => string
  metadata: (r: ReturnType<typeof generator>) => Record<string, unknown>
  /** Working hours in UTC. Agents run around the clock. */
  hours: [number, number]
}

const LANES = ['Rotterdam to Felixstowe', 'Antwerp to Gdansk', 'Hamburg to Gothenburg', 'Le Havre to Bilbao', 'Genoa to Valencia']
const SUPPLIERS = ['SUP-0192', 'SUP-0347', 'SUP-0410', 'SUP-0588', 'SUP-0731']

const WORKLOADS: Workload[] = [
  {
    namespace: 'support.chat', actor: 'ticket-triage', tier: 'fast-cheap', route: ['anthropic/claude-haiku-4-5', 'openai/gpt-4.1-mini'],
    perWeekday: 70, input: [900, 2600], output: [120, 420], cached: 0.45, latency: [600, 1900], purpose: 'answer shipper chat',
    requestId: (r) => `chat-${r.int(400000, 499999)}`, metadata: (r) => ({ ticket: `T-${r.int(48000, 49999)}`, channel: r.pick(['web', 'web', 'whatsapp']) }), hours: [0, 24],
  },
  {
    namespace: 'support.email', actor: 'mira', tier: 'fast-smart', route: ['anthropic/claude-sonnet-4-5', 'openai/gpt-4.1'],
    perWeekday: 14, input: [2200, 4800], output: [400, 900], cached: 0.2, latency: [3200, 9000], purpose: 'draft reply to shipper',
    requestId: (r) => `mail-${r.int(10000, 99999)}`, metadata: (r) => ({ ticket: `T-${r.int(48000, 49999)}` }), hours: [7, 17],
  },
  {
    namespace: 'billing.invoices', actor: 'invoice-reader', tier: 'cheapest', route: ['openai/gpt-4.1-mini', 'anthropic/claude-haiku-4-5'],
    perWeekday: 48, input: [6000, 14000], output: [500, 1200], cached: 0.1, latency: [1800, 5200], purpose: 'extract invoice lines',
    requestId: (r) => `inv-2026-${r.int(10000, 19999)}`, metadata: (r) => ({ supplier: r.pick(SUPPLIERS), pages: r.int(1, 6) }), hours: [5, 20],
  },
  {
    namespace: 'sales.outreach', actor: 'outreach-drafter', tier: 'fast-smart', route: ['anthropic/claude-sonnet-4-5', 'openai/gpt-4.1'],
    perWeekday: 22, input: [2800, 5200], output: [600, 1100], cached: 0.3, latency: [4000, 10500], purpose: 'draft first email to a lead',
    requestId: (r) => `lead-${r.int(2000, 3999)}`, metadata: (r) => ({ lead: `L-${r.int(2000, 3999)}`, lane: r.pick(LANES) }), hours: [6, 16],
  },
  {
    namespace: 'ops.customs-docs', actor: 'tomas', tier: 'smartest', route: ['openai/gpt-4.1', 'anthropic/claude-sonnet-4-5'],
    perWeekday: 9, input: [8000, 16000], output: [900, 1800], cached: 0, latency: [5000, 14000], purpose: 'check commercial invoice',
    requestId: (r) => `ship-LKF-${r.int(88000, 89999)}`, metadata: (r) => ({ shipment: `LKF-${r.int(88000, 89999)}`, hs_codes: r.int(1, 9) }), hours: [7, 18],
  },
  {
    namespace: 'eng.code-review', actor: 'tomas', tier: null, route: ['anthropic/claude-sonnet-4-5'],
    perWeekday: 6, input: [14000, 32000], output: [900, 2200], cached: 0.15, latency: [9000, 26000], purpose: 'review pull request',
    requestId: (r) => `pr-${r.int(380, 460)}`, metadata: (r) => ({ repo: 'larkspur/rate-engine', pr: r.int(380, 460) }), hours: [8, 19],
  },
  {
    namespace: 'eng.code-review', actor: 'mira', tier: null, route: ['anthropic/claude-sonnet-4-5'],
    perWeekday: 4, input: [12000, 28000], output: [800, 2000], cached: 0.15, latency: [8000, 24000], purpose: 'review pull request',
    requestId: (r) => `pr-${r.int(380, 460)}`, metadata: (r) => ({ repo: 'larkspur/customer-portal', pr: r.int(120, 190) }), hours: [8, 19],
  },
]

/** Days of local coding-agent use the demo reports. */
const LOCAL_DAYS = 14
/** Each person's local tools: how often a weekday has use, the day's fresh input tokens, and the list price per million (in, out). */
const LOCAL_TOOLS = {
  mira: [
    { tool: 'claude-code', model: 'claude-sonnet-4-5', daysUsed: 0.9, input: [180_000, 420_000] as [number, number], price: [3, 15] as [number, number] },
    { tool: 'codex', model: 'gpt-5-codex', daysUsed: 0.3, input: [60_000, 160_000] as [number, number], price: [1.25, 10] as [number, number] },
  ],
  tomas: [
    { tool: 'claude-code', model: 'claude-opus-4-1', daysUsed: 0.6, input: [90_000, 240_000] as [number, number], price: [15, 75] as [number, number] },
    { tool: 'claude-code', model: 'claude-sonnet-4-5', daysUsed: 0.8, input: [120_000, 300_000] as [number, number], price: [3, 15] as [number, number] },
  ],
}

const NAMESPACES = ['support.chat', 'support.email', 'billing.invoices', 'sales.outreach', 'ops.customs-docs', 'eng.code-review']

/** The cap that is over its limit today: outreach-drafter may spend this much per UTC day. */
const OUTREACH_DAILY_CAP_USD = 0.75

/** How a failed attempt reads in the log, by HTTP status. 0 is no answer at all. */
const FAILURES: Record<number, string> = {
  529: 'overloaded_error: Overloaded',
  503: 'service unavailable',
  500: 'server_error: The server had an error while processing your request.',
  429: 'rate_limit_error: Number of request tokens has exceeded your per-minute rate limit.',
  0: 'no answer within 30 s',
}

export async function seedDemo(db: Db, deps: Pick<Deps, 'db' | 'masterKey' | 'providers' | 'now'>, now: number): Promise<{ calls: number; spend: number }> {
  if (await db.selectFrom('users').select('id').where('email', '=', MARKER_EMAIL).executeTakeFirst()) {
    throw new Error('The demo data is already in this database. Delete the database file to start again.')
  }
  const r = generator(902699218)
  const start = windowStart(now, 'day') - (DAYS - 1) * DAY_MS

  // People. Mira and Tomás own the agents; Inês reads spend.
  const mira = await createUser(db, { email: MARKER_EMAIL, name: 'Mira Okafor', role: 'engineer' }, start - DAY_MS)
  const tomas = await createUser(db, { email: 'tomas.reyes@larkspurfreight.com', name: 'Tomás Reyes', role: 'engineer' }, start - DAY_MS)
  await createUser(db, { email: 'ines.duarte@larkspurfreight.com', name: 'Inês Duarte', role: 'viewer' }, start - DAY_MS)
  const owners = { 'ticket-triage': mira.id, 'outreach-drafter': mira.id, 'invoice-reader': tomas.id } as const
  const actorIds = { mira: mira.id, tomas: tomas.id, 'ticket-triage': 'ticket-triage', 'invoice-reader': 'invoice-reader', 'outreach-drafter': 'outreach-drafter' } as const

  for (const name of NAMESPACES) await createNamespace(db, name, start - DAY_MS)

  // Provider keys. The secrets are not real keys; a call with them would fail.
  for (const provider of ['openai', 'anthropic']) {
    if (!Object.hasOwn(deps.providers, provider)) continue
    await createKey(deps as Deps, { provider, label: KEY_LABEL[provider]!, secret: `demo-not-a-real-key-${provider}` })
  }
  await db.insertInto('catalog_models').values(MODELS.map((m) => ({
    ...m, modalities: '["text"]', is_free: 0, first_seen: start - DAY_MS, status: 'active' as const,
    quality_source: 'feed' as const, speed_source: 'feed' as const, price_source: 'provider' as const,
  }))).onConflict((oc) => oc.doNothing()).execute()
  const catalog = new Map((await db.selectFrom('catalog_models').selectAll().execute()).map((m) => [m.id, m]))

  // One token per actor.
  const tokens: Record<string, string> = {}
  for (const [key, actorId] of Object.entries(actorIds)) {
    const owner = key in owners ? owners[key as keyof typeof owners] : null
    const t = await createToken(db, {
      label: owner ? `${key} (production)` : `${key === 'mira' ? 'Mira' : 'Tomás'}'s laptop`,
      actorType: owner ? 'agent' : 'human', actorId, ownerId: owner, allowedNamespaces: ['*'],
    }, start - DAY_MS)
    tokens[key] = t.id
  }

  // Rules, in run order.
  const cardRule = await createRule(db, { name: 'Block card numbers in support', enabled: true, scopeNamespace: 'support', kind: 'detect_card', settings: {}, action: 'block' }, start)
  const keyRule = await createRule(db, { name: 'Flag API keys in code review', enabled: true, scopeNamespace: 'eng', kind: 'detect_api_key', settings: {}, action: 'flag' }, start)
  const promiseRule = await createRule(db, {
    name: 'No promised delivery dates', enabled: true, scopeNamespace: 'sales.outreach', kind: 'judged',
    settings: { rule: 'The email promises a delivery date or a transit time to the customer.' }, action: 'flag',
  }, start)
  await setJudgeSettings(db, { adapter: 'chat', model: JUDGE_MODEL, secondModel: null, low: 0.3, high: 0.7, timeoutMs: 4000, onFailure: 'flag' }, start)

  // Alert rules: a cap that is reached today, and a daily spend alert for finance.
  await createAlertRule(db, {
    name: 'Outreach daily cap', kind: 'cap', scopeType: 'actor', scopeValue: 'outreach-drafter', metric: 'spend', window: 'day',
    threshold: OUTREACH_DAILY_CAP_USD, recipients: ['ines.duarte@larkspurfreight.com'], notifyOwner: true,
  }, start)
  await createAlertRule(db, {
    name: 'Daily spend over $8', kind: 'alert', scopeType: 'all', scopeValue: null, metric: 'spend', window: 'day',
    threshold: 8, recipients: ['ines.duarte@larkspurfreight.com'], notifyOwner: false,
  }, start)

  const outageStart = windowStart(now, 'day') - 9 * DAY_MS + 13 * HOUR_MS
  const outageEnd = outageStart + 3 * HOUR_MS
  const todayStart = windowStart(now, 'day')
  let outreachToday = 0
  let calls = 0
  let spend = 0

  const usageFor = (w: Workload, model: CatalogModelRow) => {
    const inputTokens = r.int(...w.input)
    const cachedTokens = r.chance(0.7) ? Math.round(inputTokens * w.cached) : 0
    const outputTokens = r.int(...w.output)
    return { usage: { inputTokens, outputTokens, cachedTokens, reportedCostUsd: null }, cost: costOf({ inputTokens, outputTokens, cachedTokens, reportedCostUsd: null }, model) }
  }

  /** The attempts of one call: failures first, then the one that answered (or none). */
  function attemptsFor(w: Workload, time: number): { attempts: Attempt[]; answered: ModelId | null; extraMs: number } {
    const attempts: Attempt[] = []
    let extraMs = 0
    for (const [i, id] of w.route.entries()) {
      const provider = catalog.get(id)!.provider
      const inOutage = provider === 'anthropic' && time >= outageStart && time < outageEnd
      const failP = inOutage ? 0.72 : i > 0 ? 0.12 : 0.018
      if (!r.chance(failP)) {
        attempts.push({ model: id, provider, status: 200 })
        return { attempts, answered: id, extraMs }
      }
      const status = inOutage ? 529 : r.pick([529, 503, 500, 429, 0])
      attempts.push({ model: id, provider, status, error: FAILURES[status]!, ...(status === 0 ? { mayHaveBilled: true as const } : {}) })
      extraMs += status === 0 ? 30_000 : r.int(250, 1400)
    }
    return { attempts, answered: null, extraMs }
  }

  async function write(trx: Db, draft: LogDraft, latency: number) {
    await writeLog(trx, draft, draft.time + Math.round(latency))
    calls += 1
    spend += draft.cost_usd
  }

  /** One call of a workload at a given time, with its rule checks. */
  async function call(trx: Db, w: Workload, time: number) {
    const actorId = actorIds[w.actor]
    const owner = w.actor in owners ? owners[w.actor as keyof typeof owners] : null
    const log = newLogDraft(time)
    Object.assign(log, {
      request_id: w.requestId(r), namespace: w.namespace, tier: w.tier, purpose: w.purpose,
      actor_type: owner ? 'agent' : 'human', actor_id: actorId, owner_id: owner, token_id: tokens[w.actor],
      metadata: w.metadata(r),
    })

    // The cap: once outreach-drafter has spent its daily cap, its calls are rejected before routing.
    if (w.actor === 'outreach-drafter' && time >= todayStart && outreachToday >= OUTREACH_DAILY_CAP_USD) {
      Object.assign(log, { status: 'rejected' as CallStatus, error_code: 'budget_exceeded' })
      await write(trx, log, r.int(4, 15))
      return
    }
    // Card numbers pasted into support: blocked before any model is asked.
    if (w.namespace.startsWith('support') && r.chance(0.004)) {
      const hit: RuleHit = { rule_id: cardRule, kind: 'detect_card', action: 'block' }
      Object.assign(log, { status: 'rejected' as CallStatus, error_code: 'rule_blocked', rule_id: cardRule, rule_hits: [hit] })
      await write(trx, log, r.int(6, 20))
      return
    }
    if (w.namespace === 'eng.code-review' && r.chance(0.05)) log.rule_hits.push({ rule_id: keyRule, kind: 'detect_api_key', action: 'flag' })

    let judgeMs = 0
    if (w.namespace === 'sales.outreach') {
      // Every outreach email is judged first. The judge call has its own log row in the rules namespace.
      const judgeModel = catalog.get(JUDGE_MODEL)!
      const pYes = r.chance(0.09) ? r.between(0.74, 0.97) : r.between(0.01, 0.22)
      if (pYes >= 0.7) log.rule_hits.push({ rule_id: promiseRule, kind: 'judge', action: 'flag', p_yes: Math.round(pYes * 100) / 100 })
      judgeMs = r.int(380, 900)
      const judge = newLogDraft(time)
      const inputTokens = r.int(700, 1300), outputTokens = r.int(3, 8)
      const { costUsd, costSource } = costOf({ inputTokens, outputTokens, cachedTokens: 0, reportedCostUsd: null }, judgeModel)
      Object.assign(judge, {
        namespace: RULES_NAMESPACE, actor_type: 'agent', actor_id: actorId, owner_id: owner, token_id: tokens[w.actor],
        provider: judgeModel.provider, provider_key_label: KEY_LABEL[judgeModel.provider], model: judgeModel.id,
        status: 'ok' as CallStatus, input_tokens: inputTokens, output_tokens: outputTokens, cost_usd: costUsd, cost_source: costSource,
        metadata: { for_log: log.id, rules: [promiseRule] },
      })
      judge.attempts.push({ model: judgeModel.id, provider: judgeModel.provider, status: 200 })
      await write(trx, judge, judgeMs)
    }

    const { attempts, answered, extraMs } = attemptsFor(w, time)
    log.attempts = attempts
    const base = r.int(...w.latency)
    if (answered === null) {
      const lastTried = catalog.get(attempts.at(-1)!.model)!
      Object.assign(log, { status: 'failed' as CallStatus, error_code: 'provider_error', provider: lastTried.provider, provider_key_label: KEY_LABEL[lastTried.provider], model: lastTried.id })
      await write(trx, log, judgeMs + extraMs)
      return
    }
    const model = catalog.get(answered)!
    const { usage, cost } = usageFor(w, model)
    // A person who closes the tab mid-answer: the call is aborted, and the tokens so far are billed.
    const aborted = !owner && r.chance(0.012)
    const outputTokens = aborted ? Math.round(usage.outputTokens * r.between(0.1, 0.5)) : usage.outputTokens
    const billed = aborted ? costOf({ ...usage, outputTokens }, model) : cost
    Object.assign(log, {
      status: (aborted ? 'aborted' : 'ok') as CallStatus,
      provider: model.provider, provider_key_label: KEY_LABEL[model.provider], model: model.id,
      input_tokens: usage.inputTokens, output_tokens: outputTokens, cached_tokens: usage.cachedTokens,
      cost_usd: billed.costUsd, cost_source: billed.costSource,
    })
    if (w.actor === 'outreach-drafter' && time >= todayStart) outreachToday += billed.costUsd
    await write(trx, log, judgeMs + extraMs + base * (aborted ? 0.4 : 1))
  }

  await db.transaction().execute(async (trx) => {
    for (let day = 0; day < DAYS; day++) {
      const dayStart = start + day * DAY_MS
      const weekday = new Date(dayStart).getUTCDay()
      const weekend = weekday === 0 || weekday === 6
      // Growth over the two months: the last 30 days run about 27% busier than the 30 before, so "vs previous" has something to show.
      const growth = 0.8 + (day / DAYS) * 0.5
      const isToday = dayStart === todayStart
      for (const w of WORKLOADS) {
        const people = w.actor === 'mira' || w.actor === 'tomas'
        if (weekend && people) continue
        let n = Math.round(w.perWeekday * growth * (weekend ? 0.35 : 1) * r.between(0.85, 1.15))
        // Today a new lead list went in: outreach-drafter runs three times its usual load, and reaches its cap.
        if (isToday && w.actor === 'outreach-drafter') n *= 3
        const [h0, h1] = w.hours
        const times: number[] = []
        for (let i = 0; i < n; i++) {
          const t = dayStart + h0 * HOUR_MS + Math.floor(r.next() * (h1 - h0) * HOUR_MS)
          if (t < now - 60_000) times.push(t)
        }
        // Today's spike is squeezed into the hours that have passed, so it shows whatever the hour.
        if (isToday && w.actor === 'outreach-drafter' && times.length < n) {
          const span = Math.max(now - 60_000 - todayStart, HOUR_MS / 2)
          while (times.length < n) times.push(Math.max(todayStart, now - 60_000 - span) + Math.floor(r.next() * span))
        }
        times.sort((a, b) => a - b)
        for (const t of times) await call(trx, w, t)
      }
    }
  })

  // The alert job's own check, so the cap's breach is recorded as it would be on a running gateway. No email is set up.
  await evaluateRules({ db, now: () => now, email: null, publicUrl: null }, null)

  // Local coding-agent use, as `gw usage import` would report it: weekdays of the last two weeks.
  const local: Record<string, LocalUsageInput[]> = { [mira.id]: [], [tomas.id]: [] }
  for (let back = LOCAL_DAYS - 1; back >= 0; back--) {
    const dayMs = windowStart(now, 'day') - back * DAY_MS
    const weekday = new Date(dayMs).getUTCDay()
    if (weekday === 0 || weekday === 6) continue
    const day = dayOf(dayMs)
    for (const [userId, tools] of [[mira.id, LOCAL_TOOLS.mira], [tomas.id, LOCAL_TOOLS.tomas]] as const) {
      for (const t of tools) {
        if (!r.chance(t.daysUsed)) continue
        const inputTokens = r.int(...t.input)
        const outputTokens = Math.round(inputTokens * r.between(0.02, 0.05))
        const cacheReadTokens = Math.round(inputTokens * r.between(6, 14))
        const cacheWriteTokens = Math.round(inputTokens * r.between(0.4, 0.9))
        const costUsd = Math.round(((inputTokens * t.price[0] + outputTokens * t.price[1] + cacheReadTokens * t.price[0] * 0.1 + cacheWriteTokens * t.price[0] * 1.25) / 1e6) * 10000) / 10000
        local[userId]!.push({ day, tool: t.tool, model: t.model, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, costUsd })
      }
    }
  }
  for (const [userId, rows] of Object.entries(local)) if (rows.length) await storeLocalUsage(db, userId, rows, now)
  return { calls, spend }
}
