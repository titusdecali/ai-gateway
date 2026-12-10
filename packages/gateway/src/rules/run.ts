import { costOf, type Usage } from '../cost'
import type { CatalogModelRow, ProviderKeyRow, RuleRow } from '../db/types'
import { describeError, fail, type GatewayError } from '../errors'
import { newLogDraft, writeLog, type LogDraft } from '../logs'
import type { Deps } from '../pipeline'
import type { Blocked } from '../budgets'
import { usableKeys } from '../routing'
import { getSetting } from '../settings'
import { decryptSecret } from '../vault'
import { checkFixed } from './fixed'
import { chatJudge } from './judge/chat'
import { verdict } from './judge/decide'
import { jevJudge } from './judge/jev'
import { JudgeError, type Judge, type JudgeQuestion } from './judge/types'
import { CHARS_PER_TOKEN, lastMessagesThatFit, promptText } from './text'
import type { JudgeSettings, RuleHit } from './types'

/** Judge calls are logged under this namespace, so rule spend shows up like any other spend. */
export const RULES_NAMESPACE = 'gateway.rules'

// Share of the judge model's context window given to the prompt. The rest is for the rule text,
// the instructions, and the answer.
const JUDGE_CONTEXT_SHARE = 0.8
// Prompt size for the judge when the judge model's context window is not known.
const JUDGE_DEFAULT_CHARS = 100_000
// The second judge settles an unsure answer. At or above this number the rule is broken.
const SECOND_JUDGE_BROKEN_AT = 0.5
/** `rule_id` of a hit that is about the judge itself, not about one rule. */
const JUDGE_HIT_ID = 'judge'

type Message = { role: string; content: unknown }
type Who = { actorType: 'human' | 'agent' | null; actorId: string | null; ownerId: string | null; tokenId: string | null }

interface CheckInput {
  namespace: string
  purpose: string | null
  messages: Message[]
  maxOutputTokens: number | null
  candidates: CatalogModelRow[]
  keys: Map<string, ProviderKeyRow>
  who: Who
  /** Id of the log row of the call being checked. Judge rows point at it. */
  forLogId: string | null
  /** Providers and models whose cap is reached. A judge on one of them cannot be used. */
  blocked?: Pick<Blocked, 'providers' | 'models'>
  /** Called once, right before the first judge call. The call path reserves its request_id here, so a repeated id never pays for a judge. */
  beforeJudge?: () => Promise<void>
}
interface CheckResult {
  candidates: CatalogModelRow[]
  hits: RuleHit[]
  maxOutputTokens: number | null
  /** Set when the call is blocked. `ruleId` is null when the block is "the rule check could not run". */
  blocked: { ruleId: string | null; ruleName: string | null } | null
}

const covers = (scope: string | null, namespace: string) => scope === null || namespace === scope || namespace.startsWith(scope + '.')
const isModelRule = (r: RuleRow) => r.kind === 'allow_models' || r.kind === 'deny_models'

function settingsOf(rule: RuleRow): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(rule.settings)
    return typeof v === 'object' && v !== null ? v as Record<string, unknown> : {}
  } catch { return {} }
}

/** The judge for one catalog model, or null when that model cannot be used now (retired, no key, key unreadable, or capped). */
async function judgeFor(deps: Deps, settings: JudgeSettings, modelId: string | null, keys: Map<string, ProviderKeyRow>, blocked?: CheckInput['blocked']): Promise<{ judge: Judge; model: CatalogModelRow; key: ProviderKeyRow } | null> {
  if (modelId === null) return null
  const model = await deps.db.selectFrom('catalog_models').selectAll().where('id', '=', modelId).where('status', '=', 'active').executeTakeFirst()
  if (!model) return null
  if (blocked?.models.has(model.id) || blocked?.providers.has(model.provider)) return null
  const key = keys.get(model.provider)
  const adapter = Object.hasOwn(deps.providers, model.provider) ? deps.providers[model.provider] : undefined
  if (!key || !adapter) return null
  // Anthropic provider uses a non-OpenAI chat format that the chat judge does not speak.
  if (model.provider === 'anthropic' && settings.adapter !== 'jev') return null
  let apiKey: string
  try { apiKey = await decryptSecret(deps.masterKey, key) } catch { return null }
  const judge = settings.adapter === 'jev' && model.provider === 'openrouter'
    ? jevJudge(model.provider_model_id, apiKey, deps.fetch)
    : chatJudge(adapter, model.provider_model_id, apiKey, deps.fetch)
  return { judge, model, key }
}

/** One log row for one judge call. A failed write is printed and never fails the call. */
async function logJudgeCall(deps: Deps, input: CheckInput, used: { model: CatalogModelRow; key: ProviderKeyRow }, started: number, ruleIds: string[], usage: Usage | null, error: string | null): Promise<void> {
  const log: LogDraft = newLogDraft(started)
  Object.assign(log, {
    namespace: RULES_NAMESPACE, actor_type: input.who.actorType, actor_id: input.who.actorId, owner_id: input.who.ownerId, token_id: input.who.tokenId,
    provider: used.model.provider, provider_key_label: used.key.label, model: used.model.id,
    status: error === null ? 'ok' : 'failed', error_code: error === null ? null : 'provider_error',
    metadata: { for_log: input.forLogId, rules: ruleIds },
  })
  log.attempts.push(error === null ? { model: used.model.id, provider: used.model.provider, status: 200 } : { model: used.model.id, provider: used.model.provider, status: 0, error, mayHaveBilled: true })
  if (usage) {
    const { costUsd, costSource } = costOf(usage, used.model)
    Object.assign(log, { input_tokens: usage.inputTokens, output_tokens: usage.outputTokens, cached_tokens: usage.cachedTokens, cost_usd: costUsd, cost_source: costSource })
  }
  try {
    await writeLog(deps.db, log, deps.now())
  } catch (e) {
    console.error(`gateway: could not write the log row of a judge call. ${describeError(e)}`)
  }
}

/** Asks one judge and logs the call. Returns the numbers, or the JudgeError message. */
async function ask(deps: Deps, input: CheckInput, used: { judge: Judge; model: CatalogModelRow; key: ProviderKeyRow }, questions: JudgeQuestion[], text: string, timeoutMs: number): Promise<{ pYes: Map<string, number> } | { error: string }> {
  const started = deps.now()
  const ids = questions.map((q) => q.id)
  try {
    const answer = await used.judge.ask(questions, text, timeoutMs)
    await logJudgeCall(deps, input, used, started, ids, answer.usage, null)
    return { pYes: answer.pYes }
  } catch (e) {
    // Only a JudgeError message is known to be safe to store.
    const error = e instanceof JudgeError ? e.message : 'bad answer'
    await logJudgeCall(deps, input, used, started, ids, null, error)
    return { error }
  }
}

/**
 * Checks one call against the rules. It does not read `rules.enabled`: the caller decides that.
 * Fixed rules run first, in position order. Judged rules run only when no fixed rule blocked.
 */
async function check(deps: Deps, input: CheckInput): Promise<CheckResult> {
  const out: CheckResult = { candidates: input.candidates, hits: [], maxOutputTokens: input.maxOutputTokens, blocked: null }
  const all = await deps.db.selectFrom('rules').selectAll().where('enabled', '=', 1).orderBy('position').orderBy('id').execute()
  const rules = all.filter((r) => covers(r.scope_namespace, input.namespace))
  if (rules.length === 0) return out

  const text = promptText(input.messages)
  const hit = (r: RuleRow, extra: Partial<RuleHit> = {}): RuleHit => ({ rule_id: r.id, kind: r.kind, action: r.action, ...extra })
  const blockBy = (r: RuleRow) => { out.blocked = { ruleId: r.id, ruleName: r.name }; return out }

  // 1. Fixed rules.
  for (const r of rules) {
    if (r.kind === 'judged') continue
    if (isModelRule(r)) {
      const matches = (m: CatalogModelRow) => checkFixed(r, { text, purpose: input.purpose, maxOutputTokens: input.maxOutputTokens, model: m.id })
      if (r.action === 'flag') {
        const first = out.candidates[0]
        if (first && matches(first)) out.hits.push(hit(r))
        continue
      }
      const left = out.candidates.filter((m) => !matches(m))
      if (left.length === out.candidates.length) continue
      out.hits.push(hit(r))
      out.candidates = left
      if (left.length === 0) return blockBy(r)
      continue
    }
    const first = out.candidates[0]
    if (!first || !checkFixed(r, { text, purpose: input.purpose, maxOutputTokens: input.maxOutputTokens, model: first.id })) continue
    out.hits.push(hit(r))
    if (r.action === 'block') return blockBy(r)
  }

  // 2. A caller that sets no output limit gets the lowest blocking limit in scope,
  // so the rule cannot be passed by leaving the field out.
  if (out.maxOutputTokens === null) {
    for (const r of rules) {
      if (r.kind !== 'max_output_tokens' || r.action !== 'block') continue
      const limit = settingsOf(r).limit
      if (typeof limit === 'number' && Number.isFinite(limit) && limit >= 1 && (out.maxOutputTokens === null || limit < out.maxOutputTokens)) out.maxOutputTokens = limit
    }
  }

  // 3. Judged rules, all in one judge request.
  const judged = rules.filter((r) => r.kind === 'judged')
  const questions: JudgeQuestion[] = []
  for (const r of judged) {
    const ruleText = settingsOf(r).rule
    if (typeof ruleText === 'string' && ruleText.trim() !== '') questions.push({ id: r.id, rule: ruleText })
  }
  if (questions.length === 0) return out

  const settings = await getSetting(deps.db, 'rules.judge')
  // No judge model chosen at all: judged rules are skipped and the call is flagged. Nothing is spent.
  if (settings.model === null) {
    out.hits.push({ rule_id: JUDGE_HIT_ID, kind: 'judge', action: 'flag', note: 'judge_not_configured' })
    return out
  }
  const failed = (reason: string) => {
    const action = settings.onFailure === 'block' ? 'block' : 'flag'
    out.hits.push({ rule_id: JUDGE_HIT_ID, kind: 'judge', action, note: `judge_failed: ${reason}` })
    if (action === 'block') out.blocked = { ruleId: null, ruleName: null }
    return out
  }
  // A judge that is set but cannot be used (retired, no key, unreadable key, capped) is a judge failure,
  // so the admin's "on failure" setting decides. A block rule must not stop blocking when a key is retired.
  const first = await judgeFor(deps, settings, settings.model, input.keys, input.blocked)
  if (!first) return failed('unavailable')
  const maxChars = first.model.context_window !== null ? Math.floor(first.model.context_window * CHARS_PER_TOKEN * JUDGE_CONTEXT_SHARE) : JUDGE_DEFAULT_CHARS
  const cut = lastMessagesThatFit(input.messages, maxChars)
  const judgedText = promptText(cut.messages)
  const note = cut.truncated ? { note: 'truncated' } : {}

  await input.beforeJudge?.()
  const answer = await ask(deps, input, first, questions, judgedText, settings.timeoutMs)
  if ('error' in answer) return failed(answer.error)

  const asked = judged.filter((r) => questions.some((q) => q.id === r.id))
  const state = new Map<string, { verdict: 'broken' | 'ok' | 'unsure'; pYes: number }>()
  for (const r of asked) {
    // A rule the judge left out counts as unsure, never as fine.
    const p = answer.pYes.get(r.id)
    state.set(r.id, p === undefined ? { verdict: 'unsure', pYes: SECOND_JUDGE_BROKEN_AT } : { verdict: verdict(p, settings.low, settings.high), pYes: p })
  }

  // An unsure answer goes to the second judge when one is set.
  const unsure = asked.filter((r) => state.get(r.id)!.verdict === 'unsure')
  const settled = new Set<string>()
  if (unsure.length > 0) {
    const second = await judgeFor(deps, settings, settings.secondModel, input.keys, input.blocked)
    if (second) {
      const again = await ask(deps, input, second, questions.filter((q) => unsure.some((r) => r.id === q.id)), judgedText, settings.timeoutMs)
      if (!('error' in again)) {
        for (const r of unsure) {
          const p = again.pYes.get(r.id)
          if (p === undefined) continue
          state.set(r.id, { verdict: p >= SECOND_JUDGE_BROKEN_AT ? 'broken' : 'ok', pYes: p })
          settled.add(r.id)
        }
      }
    }
  }

  for (const r of asked) {
    const s = state.get(r.id)!
    if (s.verdict === 'ok') continue
    if (s.verdict === 'unsure') {
      // Unsure never blocks. The call is flagged so an admin can look at it.
      out.hits.push({ rule_id: r.id, kind: 'judged', action: 'flag', p_yes: s.pYes, note: cut.truncated ? 'unsure, truncated' : 'unsure' })
      continue
    }
    out.hits.push(hit(r, { p_yes: s.pYes, ...note }))
    if (r.action === 'block' && out.blocked === null) out.blocked = { ruleId: r.id, ruleName: r.name }
  }
  return out
}

function blockedError(b: NonNullable<CheckResult['blocked']>): GatewayError {
  if (b.ruleId === null) {
    return fail('rule_blocked', 'Blocked: the rule check could not run.', 'Try again. If it keeps failing, ask an admin to check the judge model at /admin/rules.')
  }
  return fail('rule_blocked', `Blocked by rule '${b.ruleName}'`, 'Change the request, or ask an admin about this rule at /admin/rules')
}

export interface RulesOutcome { candidates: CatalogModelRow[]; maxOutputTokens: number | null }

/**
 * The rule block for one call. Called after routing and before the request_id is reserved.
 * With the rule block off it reads one setting and returns. Hits are written to `log`.
 * A blocked call throws `rule_blocked` with `log.rule_id` set.
 */
export async function runRules(deps: Deps, ctx: {
  namespace: string; purpose: string | null; messages: Message[]; maxOutputTokens: number | null
  candidates: CatalogModelRow[]; keys: Map<string, ProviderKeyRow>; log: LogDraft
  blocked?: Pick<Blocked, 'providers' | 'models'>; beforeJudge?: () => Promise<void>
}): Promise<RulesOutcome> {
  if (!(await getSetting(deps.db, 'rules.enabled'))) return { candidates: ctx.candidates, maxOutputTokens: ctx.maxOutputTokens }
  const { log } = ctx
  const result = await check(deps, {
    namespace: ctx.namespace, purpose: ctx.purpose, messages: ctx.messages, maxOutputTokens: ctx.maxOutputTokens,
    candidates: ctx.candidates, keys: ctx.keys, forLogId: log.id, blocked: ctx.blocked, beforeJudge: ctx.beforeJudge,
    who: { actorType: log.actor_type, actorId: log.actor_id, ownerId: log.owner_id, tokenId: log.token_id },
  })
  log.rule_hits = result.hits
  if (result.blocked) {
    log.rule_id = result.blocked.ruleId
    throw blockedError(result.blocked)
  }
  return { candidates: result.candidates, maxOutputTokens: result.maxOutputTokens }
}

/**
 * For the admin test box: runs the same check on a sample prompt and reports what would happen.
 * It runs with the rule block on or off, so an admin can try rules before turning them on.
 * It writes no log row for the sample call. A judge call is still made and logged, because it costs money.
 */
export async function testRules(deps: Deps, input: {
  namespace: string; model: string; purpose: string | null; messages: Message[]; maxOutputTokens: number | null
}): Promise<{ hits: RuleHit[]; blockedBy: string | null; ms: number }> {
  const started = Date.now()
  const candidate = await deps.db.selectFrom('catalog_models').selectAll().where('id', '=', input.model).executeTakeFirst()
  const result = await check(deps, {
    namespace: input.namespace, purpose: input.purpose, messages: input.messages, maxOutputTokens: input.maxOutputTokens,
    candidates: candidate ? [candidate] : [], keys: await usableKeys(deps.db, deps.now()), forLogId: null,
    who: { actorType: null, actorId: null, ownerId: null, tokenId: null },
  })
  return { hits: result.hits, blockedBy: result.blocked?.ruleId ?? null, ms: Date.now() - started }
}

