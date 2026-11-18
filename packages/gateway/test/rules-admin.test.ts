import { describe, expect, test } from 'vitest'
import { AdminInputError } from '../src/catalog/admin'
import type { Db } from '../src/db/types'
import { newLogDraft, writeLog } from '../src/logs'
import { createRule, deleteRule, isReservedNamespace, moveRule, setJudgeSettings, setRulesEnabled, updateRule } from '../src/rules/admin'
import type { JudgeSettings, NewRule } from '../src/rules/types'
import { getSetting } from '../src/settings'
import { makeTestDb, model } from './helpers'

const rule = (over: Partial<NewRule> = {}): NewRule => ({
  name: 'No cards', enabled: true, scopeNamespace: null, kind: 'detect_card', settings: {}, action: 'block', ...over,
})
const judge = (over: Partial<JudgeSettings> = {}): JudgeSettings => ({
  adapter: 'chat', model: null, secondModel: null, low: 0.35, high: 0.65, timeoutMs: 2000, onFailure: 'flag', ...over,
})
const rejects = async (p: Promise<unknown>, message: string) => {
  const e = await p.catch((x: unknown) => x)
  expect(e).toBeInstanceOf(AdminInputError)
  expect((e as Error).message).toBe(message)
}
const order = async (db: Db) => (await db.selectFrom('rules').select(['name', 'position']).orderBy('position').execute()).map((r) => `${r.position}:${r.name}`)

describe('rule validation', () => {
  test.each<[string, Partial<NewRule>, string]>([
    ['empty name', { name: ' ' }, 'The name must be 1 to 100 characters.'],
    ['long name', { name: 'x'.repeat(101) }, 'The name must be 1 to 100 characters.'],
    ['control character in the name', { name: 'a\nb' }, 'The name must not hold control characters.'],
    ['bad scope', { scopeNamespace: 'Bad Name' }, 'The scope must be empty (all calls) or a namespace such as billing or billing.invoices.'],
    ['reserved scope', { scopeNamespace: 'gateway.rules' }, 'Namespaces under "gateway" are reserved.'],
    ['unknown kind', { kind: 'nope' as never }, 'Unknown rule kind "nope".'],
    ['unknown action', { action: 'warn' as never }, 'The action must be "block" or "flag".'],
    ['settings not an object', { settings: [] }, 'The rule settings must be an object.'],
    ['settings on a kind that takes none', { settings: { a: 1 } }, 'This kind of rule takes no settings.'],
    ['model list missing', { kind: 'deny_models', settings: {} }, 'This kind of rule needs exactly these settings: models.'],
    ['model list empty', { kind: 'deny_models', settings: { models: [] } }, 'The model list must hold 1 to 200 model ids.'],
    ['model list with a number', { kind: 'allow_models', settings: { models: [5] } }, 'The model list must hold 1 to 200 model ids.'],
    ['limit of 0', { kind: 'max_input_tokens', settings: { limit: 0 } }, 'The limit must be a whole number from 1 to 10000000.'],
    ['limit with a fraction', { kind: 'max_output_tokens', settings: { limit: 1.5 } }, 'The limit must be a whole number from 1 to 10000000.'],
    ['pattern too long', { kind: 'deny_pattern', settings: { pattern: 'a'.repeat(501), flags: '' } }, 'The pattern must be 1 to 500 characters.'],
    ['pattern flag not allowed', { kind: 'deny_pattern', settings: { pattern: 'a', flags: 'g' } }, 'The flags may hold only i, m, s, and u, each at most once.'],
    ['pattern flag twice', { kind: 'deny_pattern', settings: { pattern: 'a', flags: 'ii' } }, 'The flags may hold only i, m, s, and u, each at most once.'],
    ['pattern that does not compile', { kind: 'deny_pattern', settings: { pattern: '(', flags: '' } }, 'The pattern is not a valid regular expression.'],
    ['judged rule with no text', { kind: 'judged', settings: { rule: '  ' } }, 'The rule text must be 1 to 500 characters.'],
    ['judged rule with a control character', { kind: 'judged', settings: { rule: 'a\u0007b' } }, 'The rule text must not hold control characters.'],
  ])('%s', async (_name, over, message) => {
    const db = await makeTestDb()
    await rejects(createRule(db, rule(over), 1), message)
    expect(await db.selectFrom('rules').selectAll().execute()).toEqual([])
  })

  test('valid rules of every kind are stored', async () => {
    const db = await makeTestDb()
    const kinds: Partial<NewRule>[] = [
      { kind: 'allow_models', settings: { models: ['openrouter/a'] } },
      { kind: 'deny_models', settings: { models: ['openrouter/a'] } },
      { kind: 'max_input_tokens', settings: { limit: 1000 } },
      { kind: 'max_output_tokens', settings: { limit: 500 } },
      { kind: 'deny_pattern', settings: { pattern: 'secret\\s+project', flags: 'i' } },
      { kind: 'detect_card', settings: {} },
      { kind: 'detect_api_key', settings: {} },
      { kind: 'require_purpose', settings: {} },
      { kind: 'judged', settings: { rule: 'No legal advice.\nNo medical advice.' }, action: 'flag', scopeNamespace: 'billing' },
    ]
    for (const k of kinds) await createRule(db, rule(k), 1)
    const rows = await db.selectFrom('rules').selectAll().orderBy('position').execute()
    expect(rows.map((r) => r.position)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9])
    expect(rows[8]).toMatchObject({ kind: 'judged', action: 'flag', scope_namespace: 'billing', enabled: 1, settings: '{"rule":"No legal advice.\\nNo medical advice."}' })
  })
})

describe('rule changes', () => {
  test('create gives positions 1, 2, 3 and moveRule reorders', async () => {
    const db = await makeTestDb()
    const a = await createRule(db, rule({ name: 'a' }), 1)
    await createRule(db, rule({ name: 'b' }), 1)
    const c = await createRule(db, rule({ name: 'c' }), 1)
    expect(await order(db)).toEqual(['1:a', '2:b', '3:c'])
    await moveRule(db, c, 1)
    expect(await order(db)).toEqual(['1:c', '2:a', '3:b'])
    await moveRule(db, a, 3)
    expect(await order(db)).toEqual(['1:c', '2:b', '3:a'])
    await rejects(moveRule(db, a, 4), 'The position must be a whole number from 1 to 3.')
    await rejects(moveRule(db, 'nope', 1), 'No rule with id "nope".')
  })

  test('update changes fields, validates the result, and keeps what is not in the patch', async () => {
    const db = await makeTestDb()
    const id = await createRule(db, rule({ kind: 'max_input_tokens', settings: { limit: 100 } }), 1)
    await updateRule(db, id, { name: 'Smaller', enabled: false, action: 'flag' })
    expect(await db.selectFrom('rules').selectAll().executeTakeFirstOrThrow()).toMatchObject({ name: 'Smaller', enabled: 0, action: 'flag', kind: 'max_input_tokens', settings: '{"limit":100}' })
    await updateRule(db, id, { scopeNamespace: 'billing', settings: { limit: 50 } })
    expect(await db.selectFrom('rules').selectAll().executeTakeFirstOrThrow()).toMatchObject({ scope_namespace: 'billing', settings: '{"limit":50}' })
    // A new kind with the old settings is refused.
    await rejects(updateRule(db, id, { kind: 'detect_card' }), 'This kind of rule takes no settings.')
    await rejects(updateRule(db, 'nope', { name: 'x' }), 'No rule with id "nope".')
  })

  test('delete removes the rule and closes the gap in positions', async () => {
    const db = await makeTestDb()
    await createRule(db, rule({ name: 'a' }), 1)
    const b = await createRule(db, rule({ name: 'b' }), 1)
    await createRule(db, rule({ name: 'c' }), 1)
    await deleteRule(db, b)
    expect(await order(db)).toEqual(['1:a', '2:c'])
    await rejects(deleteRule(db, b), `No rule with id "${b}".`)
  })
})

describe('rule block settings', () => {
  test('defaults: off, chat judge, no model', async () => {
    const db = await makeTestDb()
    expect(await getSetting(db, 'rules.enabled')).toBe(false)
    expect(await getSetting(db, 'rules.judge')).toEqual({ adapter: 'chat', model: null, secondModel: null, low: 0.35, high: 0.65, timeoutMs: 2000, onFailure: 'flag' })
  })

  test('setRulesEnabled turns the rule block on and off', async () => {
    const db = await makeTestDb()
    await setRulesEnabled(db, true, 1)
    expect(await getSetting(db, 'rules.enabled')).toBe(true)
    await setRulesEnabled(db, false, 2)
    expect(await getSetting(db, 'rules.enabled')).toBe(false)
  })

  test.each<[string, Partial<JudgeSettings>, string]>([
    ['unknown adapter', { adapter: 'x' as never }, 'The judge adapter must be "chat" or "jev".'],
    ['low above high', { low: 0.7, high: 0.6 }, 'The unsure band needs 0 <= low < high <= 1.'],
    ['low equals high', { low: 0.5, high: 0.5 }, 'The unsure band needs 0 <= low < high <= 1.'],
    ['high above 1', { high: 1.1 }, 'The unsure band needs 0 <= low < high <= 1.'],
    ['timeout too short', { timeoutMs: 100 }, 'The judge timeout must be a whole number of milliseconds from 200 to 30000.'],
    ['timeout too long', { timeoutMs: 60_000 }, 'The judge timeout must be a whole number of milliseconds from 200 to 30000.'],
    ['bad onFailure', { onFailure: 'ignore' as never }, '"onFailure" must be "flag" or "block".'],
    ['judge model not in the catalog', { model: 'openrouter/none' }, 'The judge model "openrouter/none" is not in the catalog.'],
    ['second model not in the catalog', { secondModel: 'openrouter/none' }, 'The second judge model "openrouter/none" is not in the catalog.'],
    ['jev with no model', { adapter: 'jev' }, 'The Jev adapter needs a judge model.'],
    ['jev with a model of another provider', { adapter: 'jev', model: 'zenmux/x/y' }, 'The Jev adapter needs a model from the openrouter provider.'],
  ])('judge settings: %s', async (_name, over, message) => {
    const db = await makeTestDb()
    await db.insertInto('catalog_models').values(model('zenmux/x/y', { provider: 'zenmux', provider_model_id: 'x/y' })).execute()
    await rejects(setJudgeSettings(db, judge(over), 1), message)
    expect((await getSetting(db, 'rules.judge')).model).toBeNull()
  })

  test('valid judge settings are saved', async () => {
    const db = await makeTestDb()
    await db.insertInto('catalog_models').values([model('openrouter/anthropic/claude-haiku-5.5'), model('openrouter/typesafe/jev-1.13')]).execute()
    const s = judge({ adapter: 'jev', model: 'openrouter/typesafe/jev-1.13', secondModel: 'openrouter/anthropic/claude-haiku-5.5', low: 0.3, high: 0.7, timeoutMs: 3000, onFailure: 'block' })
    await setJudgeSettings(db, s, 1)
    expect(await getSetting(db, 'rules.judge')).toEqual(s)
  })
})

test('reserved namespaces', () => {
  expect(isReservedNamespace('gateway')).toBe(true)
  expect(isReservedNamespace('gateway.rules')).toBe(true)
  expect(isReservedNamespace('gateways')).toBe(false)
  expect(isReservedNamespace('billing.gateway')).toBe(false)
})

test('migration 0004: a log row stores rule_id and rule_hits, and a row with no hits stores null', async () => {
  const db = await makeTestDb()
  const plain = newLogDraft(1)
  await writeLog(db, plain, 2)
  const hit = newLogDraft(3)
  hit.rule_id = 'r1'
  hit.rule_hits = [{ rule_id: 'r1', kind: 'detect_card', action: 'block' }, { rule_id: 'r2', kind: 'judged', action: 'flag', p_yes: 0.9 }]
  await writeLog(db, hit, 4)
  const rows = await db.selectFrom('call_logs').select(['rule_id', 'rule_hits']).orderBy('time').execute()
  expect(rows[0]).toEqual({ rule_id: null, rule_hits: null })
  expect(rows[1]!.rule_id).toBe('r1')
  expect(JSON.parse(rows[1]!.rule_hits!)).toEqual(hit.rule_hits)
})
