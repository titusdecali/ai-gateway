// The rule block: rule shapes, the rule panel's form, the request body per kind, and the reorder maths.
// The kinds and their settings match the gateway (packages/gateway/src/rules/admin.ts, validateSettings).

import { api } from './api'
import { plural } from './format'
import { t } from './i18n'

export const RULE_KINDS = [
  'allow_models', 'deny_models', 'max_input_tokens', 'max_output_tokens',
  'deny_pattern', 'detect_card', 'detect_api_key', 'require_purpose', 'judged',
] as const
export type RuleKind = (typeof RULE_KINDS)[number]
export type RuleAction = 'block' | 'flag'

/** The answer of GET /rules, one row. */
export interface Rule {
  id: string; name: string; enabled: boolean; position: number
  /** null = every call; else a namespace prefix: "billing" covers billing and billing.*. */
  scopeNamespace: string | null
  kind: RuleKind; settings: Record<string, unknown>; action: RuleAction
}

export interface JudgeSettings {
  adapter: 'chat' | 'jev'
  model: string | null; secondModel: string | null
  low: number; high: number; timeoutMs: number
  onFailure: 'flag' | 'block'
}
/** The answer of GET /rules/judge: the settings, and the only models the judge can use. */
export interface JudgeAnswer { settings: JudgeSettings; models: { id: string; provider: string }[] }

/** One rule that matched, as the gateway reports it. Never holds the text that matched. */
export interface RuleHit { rule_id: string; kind: RuleKind | 'judge'; action: RuleAction; p_yes?: number; note?: string }
/** The answer of POST /rules/test. */
export interface RuleTestResult { hits: RuleHit[]; blockedBy: string | null; ms: number }

/** KIND_LABEL, KIND_HELP, PATTERN_FLAGS and missingFields keep English text (the lookup keys): wrap each with t() where it is shown. */
export const KIND_LABEL: Record<RuleKind, string> = {
  allow_models: 'Allow only these models',
  deny_models: 'Deny these models',
  max_input_tokens: 'Limit input tokens',
  max_output_tokens: 'Limit output tokens',
  deny_pattern: 'Deny a text pattern',
  detect_card: 'Detect card numbers',
  detect_api_key: 'Detect API keys',
  require_purpose: 'Require a purpose',
  judged: 'Judged by a model',
}

/** One line on what each kind checks, shown under the kind picker. */
export const KIND_HELP: Record<RuleKind, string> = {
  allow_models: 'Other models are taken out of the call’s fallback list. With none left, the call is blocked.',
  deny_models: 'These models are taken out of the call’s fallback list. With none left, the call is blocked.',
  max_input_tokens: 'Token counts are estimates: characters divided by 4.',
  max_output_tokens: 'Checks the output limit the call asks for. A call that sets none gets this limit.',
  deny_pattern: 'A regular expression, checked on the first and last 200,000 characters of the prompt. A slow pattern slows every call in scope.',
  detect_card: 'Finds 13 to 19 digit numbers that pass the card check. A number followed by another number after one space is missed.',
  detect_api_key: 'Matches the shapes of common keys. It can match a string that is not a real key.',
  require_purpose: 'The call must carry a purpose field.',
  judged: 'A judge model reads the prompt and answers whether it breaks your rule. Each check is a call that costs money.',
}

export const PATTERN_FLAGS = [
  { flag: 'i', label: 'Ignore case' },
  { flag: 'm', label: 'Multi-line' },
  { flag: 's', label: 'Dot matches new lines' },
  { flag: 'u', label: 'Unicode' },
] as const

/** The rule panel's fields. Every kind's settings live side by side so switching kind keeps what was typed. */
export interface RuleForm {
  name: string
  enabled: boolean
  /** Empty = every call. */
  scopeNamespace: string
  kind: RuleKind
  action: RuleAction
  models: string[]
  limit: string
  pattern: string
  flags: string
  ruleText: string
}

/** A new rule's form. A judged rule starts with "flag": read its hits before it blocks anything. */
export function emptyRuleForm(kind: RuleKind = 'deny_pattern'): RuleForm {
  return { name: '', enabled: true, scopeNamespace: '', kind, action: defaultAction(kind), models: [], limit: '', pattern: '', flags: 'i', ruleText: '' }
}

export function defaultAction(kind: RuleKind): RuleAction {
  return kind === 'judged' ? 'flag' : 'block'
}

/** The form for an existing rule. */
export function formFromRule(r: Rule): RuleForm {
  const s = r.settings
  const f = emptyRuleForm(r.kind)
  f.name = r.name
  f.enabled = r.enabled
  f.scopeNamespace = r.scopeNamespace ?? ''
  f.action = r.action
  if (Array.isArray(s.models)) f.models = s.models.filter((m): m is string => typeof m === 'string')
  if (typeof s.limit === 'number') f.limit = String(s.limit)
  if (typeof s.pattern === 'string') f.pattern = s.pattern
  if (typeof s.flags === 'string') f.flags = s.flags
  if (typeof s.rule === 'string') f.ruleText = s.rule
  return f
}

/** The settings object for the kind, exactly the keys the gateway accepts. */
export function settingsFor(f: RuleForm): Record<string, unknown> {
  switch (f.kind) {
    case 'allow_models':
    case 'deny_models':
      return { models: [...f.models] }
    case 'max_input_tokens':
    case 'max_output_tokens':
      return { limit: Number(f.limit.replace(/[,\s_]/g, '')) }
    case 'deny_pattern':
      return { pattern: f.pattern, flags: f.flags }
    case 'judged':
      return { rule: f.ruleText }
    default:
      return {}
  }
}

/** The body for POST /rules and PATCH /rules/:id. */
export function ruleBody(f: RuleForm): { name: string; enabled: boolean; scopeNamespace: string | null; kind: RuleKind; settings: Record<string, unknown>; action: RuleAction } {
  const scope = f.scopeNamespace.trim()
  return { name: f.name.trim(), enabled: f.enabled, scopeNamespace: scope === '' ? null : scope, kind: f.kind, settings: settingsFor(f), action: f.action }
}

/** The fields still missing, named for the person, so a submit can say what to fill in. */
export function missingFields(f: RuleForm): string[] {
  const out: string[] = []
  if (f.name.trim() === '') out.push('a name')
  if ((f.kind === 'allow_models' || f.kind === 'deny_models') && f.models.length === 0) out.push('at least one model')
  if ((f.kind === 'max_input_tokens' || f.kind === 'max_output_tokens') && f.limit.trim() === '') out.push('the token limit')
  if (f.kind === 'deny_pattern' && f.pattern === '') out.push('the pattern')
  if (f.kind === 'judged' && f.ruleText.trim() === '') out.push('the rule text')
  return out
}

/** Where the scope reads in a list: "Every call" or "billing and below". */
export function scopeText(scopeNamespace: string | null): string {
  return scopeNamespace === null ? t('Every call') : t('{name} and below', { name: scopeNamespace })
}

/** A short line on the settings, for the rule list: "2 models", "Over 8,000 tokens", "/password/i". */
export function settingsSummary(r: Pick<Rule, 'kind' | 'settings'>): string {
  const s = r.settings
  switch (r.kind) {
    case 'allow_models':
    case 'deny_models': {
      const m = Array.isArray(s.models) ? s.models : []
      return m.length === 1 ? String(m[0]) : plural(m.length, 'model')
    }
    case 'max_input_tokens':
    case 'max_output_tokens':
      return typeof s.limit === 'number' ? t('Over {limit} tokens', { limit: s.limit.toLocaleString('en-US') }) : ''
    case 'deny_pattern':
      return typeof s.pattern === 'string' ? `/${s.pattern}/${typeof s.flags === 'string' ? s.flags : ''}` : ''
    case 'judged':
      return typeof s.rule === 'string' ? s.rule : ''
    default:
      return ''
  }
}

/**
 * The position to send to POST /rules/:id/move when a rule moves `delta` places (up is -1).
 * Positions start at 1. Returns null when the rule cannot move that way.
 */
export function movePosition(ids: string[], id: string, delta: number): number | null {
  const from = ids.indexOf(id)
  if (from < 0) return null
  const to = from + delta
  if (to < 0 || to >= ids.length || to === from) return null
  return to + 1
}

/**
 * Moves a rule `delta` places (up is -1) on the gateway. Returns the new position, or null when the
 * rule is already at that end and nothing was sent.
 */
export async function sendMove(ids: string[], id: string, delta: number): Promise<number | null> {
  const position = movePosition(ids, id, delta)
  if (position === null) return null
  await api(`/rules/${encodeURIComponent(id)}/move`, { body: { position } })
  return position
}

/** The list after moving `id` to `position` (1 = first), the same way the gateway renumbers. */
export function reorder<T extends { id: string }>(rows: T[], id: string, position: number): T[] {
  const row = rows.find((r) => r.id === id)
  if (!row) return rows
  const rest = rows.filter((r) => r.id !== id)
  rest.splice(position - 1, 0, row)
  return rest
}
