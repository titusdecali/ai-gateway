// Shapes and lookups for the Overview and Logs pages. The shapes match the gateway's report routes
// (packages/gateway/src/admin/routes-reports.ts and reports.ts). Kept apart from api.ts so the pages
// built at the same time do not edit one file.

import { api, ApiError, type CallAttempt, type GatewayToken, type LogRow, type User } from './api'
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

export interface FilterValues { namespaces: string[]; actors: string[]; owners: string[]; providers: string[]; models: string[] }

/** The namespace the gateway logs its own rule checks under. Hidden unless a filter names it. */
export const RULES_NAMESPACE = 'gateway.rules'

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

let people: Promise<Map<string, User>> | null = null

/**
 * People by user id, so a person reads as a name and not an id. Only an admin may list people;
 * for anyone else the map is empty and a person shows as a short id.
 */
export function loadPeople(): Promise<Map<string, User>> {
  if (session.state?.user?.role !== 'admin') return Promise.resolve(new Map())
  people ??= api<{ items: User[] }>('/users', { query: { limit: 200 } })
    .then((p) => new Map(p.items.map((u) => [u.id, u])))
    .catch(() => {
      people = null
      return new Map<string, User>()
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

/**
 * People to show by name: the admin's people list, plus each agent owner's email from the overview.
 * A viewer cannot list people, so for them an owner reads as an email instead of an id.
 */
export function withOwnerEmails(people: Map<string, User>, o: Overview | null): Map<string, User> {
  if (!o) return people
  const out = new Map(people)
  for (const w of o.agentsByOwner) {
    if (!out.has(w.owner) && w.email) out.set(w.owner, { id: w.owner, email: w.email, name: w.email, role: 'viewer' })
  }
  return out
}

/** A user id that has no name to show: its first 8 characters. Agent names are short and kept whole. */
export function actorName(id: string | null, peopleById: Map<string, User>): string | null {
  if (id === null) return null
  const p = peopleById.get(id)
  if (p) return p.name
  return /^[0-9a-f]{8}-[0-9a-f]{4}-/.test(id) ? `${id.slice(0, 8)}…` : id
}

/** True when an ApiError is worth showing; a 401 is handled by the router. */
export function shownError(e: unknown): ApiError {
  return e instanceof ApiError ? e : new ApiError(0, 'unknown', 'Something went wrong while loading.', 'Try again.')
}

/** What a rule's kind does, in words, for a person who cannot read the rule list. */
export const RULE_KIND_TEXT: Record<string, string> = {
  allow_models: 'Allowed models', deny_models: 'Denied models', max_input_tokens: 'Input token limit', max_output_tokens: 'Output token limit',
  deny_pattern: 'Blocked pattern', detect_card: 'Card number', detect_api_key: 'API key', require_purpose: 'Purpose required',
  judged: 'Judged rule', judge: 'Judged rule',
}
