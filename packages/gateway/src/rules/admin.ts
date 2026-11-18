import { AdminInputError } from '../catalog/admin'
import type { Db } from '../db/types'
import { NAMESPACE_PATTERN } from '../envelope'
import { setSetting } from '../settings'
import { JUDGE_ADAPTERS, RULE_ACTIONS, RULE_KINDS, type JudgeSettings, type NewRule, type RuleKind } from './types'

// Functions an admin screen calls to manage the rule block. Each one checks its input, then writes.

const CONTROL_CHARS = /[\x00-\x1f\x7f]/
// A judged rule may hold line breaks, and nothing else below a space.
const CONTROL_CHARS_EXCEPT_NEWLINE = /[\x00-\x09\x0b-\x1f\x7f]/

const NAME_MAX = 100
// Enough for a real rule, and short enough to read in a list.
const TEXT_MAX = 500
// A list of models longer than this is a mistake.
const MODEL_LIST_MAX = 200
// No model accepts more tokens than this in one call.
const TOKEN_LIMIT_MAX = 10_000_000
// The judge must answer before the caller gives up, and must have time to answer at all.
const JUDGE_TIMEOUT_MIN_MS = 200
const JUDGE_TIMEOUT_MAX_MS = 30_000
const PATTERN_FLAGS = /^[imsu]*$/

/** Namespaces under `gateway` are used by the gateway itself, for example `gateway.rules`. */
export const isReservedNamespace = (name: string) => name === 'gateway' || name.startsWith('gateway.')

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

function validateSettings(kind: RuleKind, settings: unknown): void {
  if (!isObject(settings)) throw new AdminInputError('The rule settings must be an object.')
  const keys = Object.keys(settings)
  const only = (...allowed: string[]) => {
    if (keys.some((k) => !allowed.includes(k)) || allowed.some((k) => !keys.includes(k))) {
      throw new AdminInputError(allowed.length === 0 ? 'This kind of rule takes no settings.' : `This kind of rule needs exactly these settings: ${allowed.join(', ')}.`)
    }
  }
  switch (kind) {
    case 'allow_models':
    case 'deny_models': {
      only('models')
      const m = settings.models
      if (!Array.isArray(m) || m.length < 1 || m.length > MODEL_LIST_MAX || m.some((x) => typeof x !== 'string' || x === '')) {
        throw new AdminInputError(`The model list must hold 1 to ${MODEL_LIST_MAX} model ids.`)
      }
      return
    }
    case 'max_input_tokens':
    case 'max_output_tokens': {
      only('limit')
      const n = settings.limit
      if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > TOKEN_LIMIT_MAX) {
        throw new AdminInputError(`The limit must be a whole number from 1 to ${TOKEN_LIMIT_MAX}.`)
      }
      return
    }
    case 'deny_pattern': {
      only('pattern', 'flags')
      const { pattern, flags } = settings
      if (typeof pattern !== 'string' || pattern.length < 1 || pattern.length > TEXT_MAX) {
        throw new AdminInputError(`The pattern must be 1 to ${TEXT_MAX} characters.`)
      }
      if (typeof flags !== 'string' || !PATTERN_FLAGS.test(flags) || new Set(flags).size !== flags.length) {
        throw new AdminInputError('The flags may hold only i, m, s, and u, each at most once.')
      }
      try { new RegExp(pattern, flags) } catch { throw new AdminInputError('The pattern is not a valid regular expression.') }
      return
    }
    case 'judged': {
      only('rule')
      const text = settings.rule
      if (typeof text !== 'string' || text.trim().length < 1 || text.length > TEXT_MAX) {
        throw new AdminInputError(`The rule text must be 1 to ${TEXT_MAX} characters.`)
      }
      if (CONTROL_CHARS_EXCEPT_NEWLINE.test(text)) throw new AdminInputError('The rule text must not hold control characters.')
      return
    }
    case 'detect_card':
    case 'detect_api_key':
    case 'require_purpose':
      only()
      return
  }
}

function validate(r: NewRule): void {
  if (typeof r.name !== 'string' || r.name.trim().length < 1 || r.name.length > NAME_MAX) {
    throw new AdminInputError(`The name must be 1 to ${NAME_MAX} characters.`)
  }
  if (CONTROL_CHARS.test(r.name)) throw new AdminInputError('The name must not hold control characters.')
  if (typeof r.enabled !== 'boolean') throw new AdminInputError('"enabled" must be true or false.')
  if (r.scopeNamespace !== null) {
    if (typeof r.scopeNamespace !== 'string' || !NAMESPACE_PATTERN.test(r.scopeNamespace)) {
      throw new AdminInputError('The scope must be empty (all calls) or a namespace such as billing or billing.invoices.')
    }
    if (isReservedNamespace(r.scopeNamespace)) throw new AdminInputError('Namespaces under "gateway" are reserved.')
  }
  if (!(RULE_KINDS as readonly string[]).includes(r.kind)) throw new AdminInputError(`Unknown rule kind "${String(r.kind)}".`)
  if (!(RULE_ACTIONS as readonly string[]).includes(r.action)) throw new AdminInputError('The action must be "block" or "flag".')
  validateSettings(r.kind, r.settings)
}

async function requireRule(db: Db, id: string) {
  const row = await db.selectFrom('rules').selectAll().where('id', '=', id).executeTakeFirst()
  if (!row) throw new AdminInputError(`No rule with id "${id}".`)
  return row
}

/** Adds a rule at the end of the list. Returns its id. */
export async function createRule(db: Db, r: NewRule, now: number): Promise<string> {
  validate(r)
  const last = await db.selectFrom('rules').select((eb) => eb.fn.max('position').as('p')).executeTakeFirst()
  const id = crypto.randomUUID()
  await db.insertInto('rules').values({
    id, name: r.name, enabled: r.enabled ? 1 : 0, position: Number(last?.p ?? 0) + 1,
    scope_namespace: r.scopeNamespace, kind: r.kind, settings: JSON.stringify(r.settings), action: r.action, created_at: now,
  }).execute()
  return id
}

export async function updateRule(db: Db, id: string, patch: Partial<NewRule>): Promise<void> {
  const row = await requireRule(db, id)
  let stored: unknown = {}
  try { stored = JSON.parse(row.settings) } catch { /* a bad stored value is replaced by the patch or refused below */ }
  const next: NewRule = {
    name: patch.name ?? row.name,
    enabled: patch.enabled ?? row.enabled === 1,
    scopeNamespace: patch.scopeNamespace !== undefined ? patch.scopeNamespace : row.scope_namespace,
    kind: patch.kind ?? row.kind,
    settings: patch.settings !== undefined ? patch.settings : stored,
    action: patch.action ?? row.action,
  }
  validate(next)
  await db.updateTable('rules').set({
    name: next.name, enabled: next.enabled ? 1 : 0, scope_namespace: next.scopeNamespace,
    kind: next.kind, settings: JSON.stringify(next.settings), action: next.action,
  }).where('id', '=', id).execute()
}

async function renumber(db: Db, ids: string[]): Promise<void> {
  for (let i = 0; i < ids.length; i++) await db.updateTable('rules').set({ position: i + 1 }).where('id', '=', ids[i]!).execute()
}

export async function deleteRule(db: Db, id: string): Promise<void> {
  await requireRule(db, id)
  await db.deleteFrom('rules').where('id', '=', id).execute()
  const rest = await db.selectFrom('rules').select('id').orderBy('position').orderBy('id').execute()
  await renumber(db, rest.map((r) => r.id))
}

/** Moves a rule to `position` (1 = first) and renumbers the others. Rules run in position order. */
export async function moveRule(db: Db, id: string, position: number): Promise<void> {
  await requireRule(db, id)
  const all = await db.selectFrom('rules').select('id').orderBy('position').orderBy('id').execute()
  if (!Number.isInteger(position) || position < 1 || position > all.length) {
    throw new AdminInputError(`The position must be a whole number from 1 to ${all.length}.`)
  }
  const ids = all.map((r) => r.id).filter((x) => x !== id)
  ids.splice(position - 1, 0, id)
  await renumber(db, ids)
}

export async function setRulesEnabled(db: Db, on: boolean, now: number): Promise<void> {
  if (typeof on !== 'boolean') throw new AdminInputError('"enabled" must be true or false.')
  await setSetting(db, 'rules.enabled', on, now)
}

export async function setJudgeSettings(db: Db, s: JudgeSettings, now: number): Promise<void> {
  if (!(JUDGE_ADAPTERS as readonly string[]).includes(s.adapter)) throw new AdminInputError('The judge adapter must be "chat" or "jev".')
  const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
  if (!num(s.low) || !num(s.high) || s.low < 0 || s.high > 1 || s.low >= s.high) {
    throw new AdminInputError('The unsure band needs 0 <= low < high <= 1.')
  }
  if (!Number.isInteger(s.timeoutMs) || s.timeoutMs < JUDGE_TIMEOUT_MIN_MS || s.timeoutMs > JUDGE_TIMEOUT_MAX_MS) {
    throw new AdminInputError(`The judge timeout must be a whole number of milliseconds from ${JUDGE_TIMEOUT_MIN_MS} to ${JUDGE_TIMEOUT_MAX_MS}.`)
  }
  if (s.onFailure !== 'flag' && s.onFailure !== 'block') throw new AdminInputError('"onFailure" must be "flag" or "block".')
  for (const [label, id] of [['judge model', s.model], ['second judge model', s.secondModel]] as const) {
    if (id === null) continue
    const row = typeof id === 'string' ? await db.selectFrom('catalog_models').select(['id', 'provider']).where('id', '=', id).executeTakeFirst() : undefined
    if (!row) throw new AdminInputError(`The ${label} "${String(id)}" is not in the catalog.`)
    if (s.adapter === 'jev' && label === 'judge model' && row.provider !== 'openrouter') {
      throw new AdminInputError('The Jev adapter needs a model from the openrouter provider.')
    }
  }
  if (s.adapter === 'jev' && s.model === null) throw new AdminInputError('The Jev adapter needs a judge model.')
  await setSetting(db, 'rules.judge', {
    adapter: s.adapter, model: s.model, secondModel: s.secondModel, low: s.low, high: s.high, timeoutMs: s.timeoutMs, onFailure: s.onFailure,
  }, now)
}
