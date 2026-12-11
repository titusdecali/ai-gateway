// Shapes and lookups for the Overview and Logs pages. The shapes match the gateway's report routes
// (packages/gateway/src/admin/routes-reports.ts and reports.ts). Kept apart from api.ts so the pages
// built at the same time do not edit one file.

import { api, ApiError, type CallAttempt, type GatewayToken, type LogRow } from './api'
import { t } from './i18n'
import { session } from './session'

export interface Overview {
  totals: { spend: number; calls: number; errors: number; fallbacks: number; rejected: number; spendWithoutRuleChecks: number }
  series: { bucket: number; namespace: string; spend: number; calls: number }[]
  topNamespaces: { namespace: string; spend: number; calls: number }[]
  topActors: { actor: string; spend: number; calls: number }[]
  topModels: { model: string; spend: number; calls: number }[]
  agentsByOwner: { owner: string; email: string | null; spend: number; calls: number; agents: number; ownCalls: number; ownSpend: number }[]
  providers: {
    provider: string; calls: number; errors: number; fallbacks: number; errorRate: number; fallbackRate: number
    failedAttempts: number; attemptFailureRate: number
  }[]
  attemptsSampled: boolean
  ruleChecks: { spend: number; calls: number }
  /** Usage that machines reported for their local coding agents: the top lines by cost. Never part of the totals. */
  localUsage: { user: string; tool: string; model: string; costUsd: number; inputTokens: number; outputTokens: number }[]
  /** The same filter over the range of equal length just before this one. One series row per time bucket. */
  previous: { from: number; to: number; totals: Overview['totals']; series: { bucket: number; spend: number; calls: number }[] }
}

export interface RuleHit { rule_id: string; kind: string; action: 'block' | 'flag'; p_yes?: number; note?: string }

/** A row of GET /logs. The list leaves out attempts and metadata. */
export interface LogListRow extends LogRow {
  purpose: string | null; token_id: string | null; rule_id: string | null; rule_hits: RuleHit[] | null; cost_source: string | null
}

/** GET /logs/:id: every field. */
export interface LogDetail extends LogListRow {
  attempts: CallAttempt[]
  metadata: Record<string, unknown> | null
}

export interface LogPage { rows: LogListRow[]; nextCursor: string | null }

/** Lines the overview's local usage holds at most (local-usage.ts OVERVIEW_LINES). */
export const LOCAL_USAGE_LINES = 10

export interface FilterValues { namespaces: string[]; actors: string[]; owners: string[]; providers: string[]; models: string[] }

/** The namespace the gateway logs its own rule checks under. Hidden unless a filter names it. */
export const RULES_NAMESPACE = 'gateway.rules'
/** The gateway's own report questions are logged under this app (gateway/src/admin/insights.ts). */
export const INSIGHTS_NAMESPACE = 'gateway.insights'
/** An app's name as shown on screen. The gateway's own report calls get a plain name. */
export const appLabel = (namespace: string): string => (namespace === INSIGHTS_NAMESPACE ? t('Reports written by a model') : namespace)

/** The calls a log list matches. The overview counts the same rows, plus the rule-check rows it adds. */
export function matchedCalls(o: Overview, namespaceFilter: string | undefined): number {
  const namesRules = namespaceFilter === RULES_NAMESPACE
  return o.totals.calls + o.totals.rejected - (namesRules ? 0 : o.ruleChecks.calls)
}

// ---- Lookups, read once per visit ----

let filterValues: Promise<FilterValues> | null = null

/** The values the filter bar offers: what the logs of the last 90 days hold. */
export function loadFilterValues(): Promise<FilterValues> {
  filterValues ??= api<FilterValues>('/filters').catch((e: unknown) => {
    filterValues = null
    throw e
  })
  return filterValues
}

/** A person as GET /people gives them: id and name only. */
export interface Person { id: string; name: string }

let people: Promise<Map<string, Person>> | null = null

/** People by user id, so a person reads as a name and not an id. Every role may read the names. */
export function loadPeople(): Promise<Map<string, Person>> {
  people ??= api<{ people: Person[] }>('/people')
    .then((p) => new Map(p.people.map((u) => [u.id, u])))
    .catch(() => {
      people = null
      return new Map<string, Person>()
    })
  return people
}

let ruleNames: Promise<Map<string, string>> | null = null

/** Rule names by id, for the rule hits of a call. Admins only; others see the rule's kind. */
export function loadRuleNames(): Promise<Map<string, string>> {
  if (session.state?.user?.role !== 'admin') return Promise.resolve(new Map())
  ruleNames ??= api<{ rules: { id: string; name: string }[] }>('/rules')
    .then((r) => new Map(r.rules.map((x) => [x.id, x.name])))
    .catch(() => {
      ruleNames = null
      return new Map<string, string>()
    })
  return ruleNames
}

let agentOwners: Promise<Map<string, string>> | null = null

/**
 * Agent name to owner id, read from the tokens, so the overview can list each owner's agents.
 * Admins only: anyone else gets an empty map and sees each owner's agents as one line.
 */
export function loadAgentOwners(): Promise<Map<string, string>> {
  if (session.state?.user?.role !== 'admin') return Promise.resolve(new Map())
  agentOwners ??= api<{ items: GatewayToken[] }>('/tokens', { query: { limit: 200 } })
    .then((p) => new Map(p.items.filter((t) => t.actor_type === 'agent' && t.owner_id).map((t) => [t.actor_id, t.owner_id!])))
    .catch(() => {
      agentOwners = null
      return new Map<string, string>()
    })
  return agentOwners
}

/** A user id that has no name to show: its first 8 characters. Agent names are short and kept whole. */
export function actorName(id: string | null, peopleById: Map<string, Person>): string | null {
  if (id === null) return null
  const p = peopleById.get(id)
  if (p) return p.name
  return /^[0-9a-f]{8}-[0-9a-f]{4}-/.test(id) ? `${id.slice(0, 8)}…` : id
}

/** True when an ApiError is worth showing; a 401 is handled by the router. */
export function shownError(e: unknown): ApiError {
  return e instanceof ApiError ? e : new ApiError(0, 'unknown', t('Something went wrong while loading.'), t('Try again.'))
}

/** What a rule's kind does, in words, for a person who cannot read the rule list. English keys: wrap each with t() where it is shown. */
export const RULE_KIND_TEXT: Record<string, string> = {
  allow_models: 'Allowed models', deny_models: 'Denied models', max_input_tokens: 'Input token limit', max_output_tokens: 'Output token limit',
  deny_pattern: 'Blocked pattern', detect_card: 'Card number', detect_api_key: 'API key', require_purpose: 'Purpose required',
  judged: 'Judged rule', judge: 'Judged rule',
}
