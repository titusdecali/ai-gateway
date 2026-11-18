import { expect, test } from 'vitest'
import { AdminInputError } from '../src/catalog/admin'
import { createAlertRule, deleteAlertRule, setUnusualSettings, updateAlertRule, type NewAlertRule } from '../src/alerts/rules'
import { getSetting } from '../src/settings'
import { makeDeps } from './helpers'

const NOW = 1_700_000_000_000
const good: NewAlertRule = {
  name: 'Daily spend', kind: 'alert', scopeType: 'all', scopeValue: null, metric: 'spend', window: 'day',
  threshold: 50, recipients: ['a@example.com'], notifyOwner: false,
}
const bad = async (over: Partial<NewAlertRule>, message: RegExp) => {
  const { deps } = await makeDeps()
  const p = createAlertRule(deps.db, { ...good, ...over }, NOW)
  await expect(p).rejects.toBeInstanceOf(AdminInputError)
  await expect(createAlertRule(deps.db, { ...good, ...over }, NOW)).rejects.toThrow(message)
}

test('creates a rule and stores it', async () => {
  const { deps } = await makeDeps()
  const id = await createAlertRule(deps.db, good, NOW)
  const row = await deps.db.selectFrom('alert_rules').selectAll().where('id', '=', id).executeTakeFirstOrThrow()
  expect(row).toMatchObject({ name: 'Daily spend', kind: 'alert', scope_type: 'all', scope_value: null, metric: 'spend', time_window: 'day', threshold: 50, notify_owner: 0, enabled: 1, created_at: NOW })
  expect(JSON.parse(row.recipients)).toEqual(['a@example.com'])
})

test('rejects a bad name', async () => {
  await bad({ name: '' }, /name must be 1 to 100 characters/)
  await bad({ name: 'x'.repeat(101) }, /name must be 1 to 100 characters/)
})
test('rejects a bad kind, scope type, metric, or window', async () => {
  await bad({ kind: 'x' as never }, /kind must be one of/)
  await bad({ scopeType: 'team' as never, scopeValue: 'a' }, /scope type must be one of/)
  await bad({ metric: 'tokens' as never }, /metric must be one of/)
  await bad({ window: 'week' as never }, /window must be one of/)
})
test('scope value is null only for scope all', async () => {
  await bad({ scopeType: 'actor', scopeValue: null }, /scope value is required/)
  await bad({ scopeType: 'all', scopeValue: 'x' }, /Scope 'all' takes no value/)
})
test('a namespace value is a valid namespace or *', async () => {
  await bad({ scopeType: 'namespace', scopeValue: 'Bad Name' }, /not a valid namespace/)
  const { deps } = await makeDeps()
  await createAlertRule(deps.db, { ...good, scopeType: 'namespace', scopeValue: '*' }, NOW)
  await createAlertRule(deps.db, { ...good, scopeType: 'namespace', scopeValue: 'billing.invoices' }, NOW)
})
test('threshold must be finite and above 0', async () => {
  await bad({ threshold: 0 }, /threshold must be a number above 0/)
  await bad({ threshold: -1 }, /threshold must be a number above 0/)
  await bad({ threshold: Number.NaN }, /threshold must be a number above 0/)
  await bad({ threshold: Number.POSITIVE_INFINITY }, /threshold must be a number above 0/)
})
test('recipients: at most 20, each like an email address', async () => {
  await bad({ recipients: ['not-an-email'] }, /not an email address/)
  await bad({ recipients: Array.from({ length: 21 }, (_, i) => `u${i}@example.com`) }, /at most 20 recipients/)
})
test('a rule needs a recipient or notify owner', async () => {
  await bad({ recipients: [], notifyOwner: false }, /at least one recipient or notify owner/)
  const { deps } = await makeDeps()
  await createAlertRule(deps.db, { ...good, scopeType: 'actor', scopeValue: '*', recipients: [], notifyOwner: true }, NOW)
  await createAlertRule(deps.db, { ...good, scopeType: 'owner', scopeValue: 'u1', recipients: [], notifyOwner: true }, NOW)
})
test('notify owner with no recipients needs scope actor or owner', async () => {
  await bad({ scopeType: 'namespace', scopeValue: '*', recipients: [], notifyOwner: true }, /Notify owner needs scope actor or owner/)
  await bad({ recipients: [], notifyOwner: true }, /Notify owner needs scope actor or owner/)
})
test('control characters are rejected in the name and the scope value', async () => {
  await bad({ name: 'a\nb' }, /name must not hold control characters/)
  await bad({ name: 'a\u007fb' }, /name must not hold control characters/)
  await bad({ scopeType: 'actor', scopeValue: 'bot\u0000' }, /scope value must not hold control characters/)
})
test('recipient addresses with list or header characters are rejected', async () => {
  for (const a of ['a@x.com,b@x.com', 'a@x.com;b@x.com', 'Ada <a@x.com>', '"a"@x.com', 'a@x.com\r\nBcc: z@x.com', 'a(b)@x.com']) {
    await bad({ recipients: [a] }, /not an email address/)
  }
})
test('a calls threshold must be a whole number', async () => {
  await bad({ metric: 'calls', threshold: 2.5 }, /calls threshold must be a whole number/)
  const { deps } = await makeDeps()
  await createAlertRule(deps.db, { ...good, metric: 'calls', threshold: 3 }, NOW)
})
test('disabling a rule deletes its state rows', async () => {
  const { deps } = await makeDeps()
  const id = await createAlertRule(deps.db, good, NOW)
  await deps.db.insertInto('alert_state').values({ state_key: `${id}|all`, breached: 1, window_start: 0, last_email_at: null, last_value: 1 }).execute()
  await updateAlertRule(deps.db, id, { threshold: 60 })
  expect(await deps.db.selectFrom('alert_state').select('state_key').execute()).toHaveLength(1)
  await updateAlertRule(deps.db, id, { enabled: false })
  expect(await deps.db.selectFrom('alert_state').select('state_key').execute()).toHaveLength(0)
})

test('updates a rule and validates the merged result', async () => {
  const { deps } = await makeDeps()
  const id = await createAlertRule(deps.db, good, NOW)
  await updateAlertRule(deps.db, id, { threshold: 75, enabled: false })
  const row = await deps.db.selectFrom('alert_rules').selectAll().where('id', '=', id).executeTakeFirstOrThrow()
  expect(row).toMatchObject({ threshold: 75, enabled: 0, name: 'Daily spend' })
  await expect(updateAlertRule(deps.db, id, { threshold: -5 })).rejects.toThrow(/threshold/)
  await expect(updateAlertRule(deps.db, 'nope', { threshold: 5 })).rejects.toThrow(/No alert rule/)
})

test('delete removes the rule and its state rows only', async () => {
  const { deps } = await makeDeps()
  const id = await createAlertRule(deps.db, good, NOW)
  const other = await createAlertRule(deps.db, good, NOW)
  await deps.db.insertInto('alert_state').values([
    { state_key: `${id}|all`, breached: 1, window_start: 0, last_email_at: null, last_value: 1 },
    { state_key: `${other}|all`, breached: 1, window_start: 0, last_email_at: null, last_value: 1 },
    { state_key: 'unusual|actor|bot', breached: 1, window_start: 0, last_email_at: null, last_value: 1 },
  ]).execute()
  await deleteAlertRule(deps.db, id)
  expect((await deps.db.selectFrom('alert_rules').select('id').execute()).map((r) => r.id)).toEqual([other])
  expect((await deps.db.selectFrom('alert_state').select('state_key').orderBy('state_key').execute()).map((r) => r.state_key))
    .toEqual([`${other}|all`, 'unusual|actor|bot'].sort())
  await expect(deleteAlertRule(deps.db, id)).rejects.toThrow(/No alert rule/)
})

test('unusual settings are validated and saved', async () => {
  const { deps } = await makeDeps()
  await setUnusualSettings(deps.db, { enabled: false, multiplier: 4, floorUsd: 10 }, NOW)
  expect(await getSetting(deps.db, 'alerts.unusual')).toEqual({ enabled: false, multiplier: 4, floorUsd: 10 })
  await expect(setUnusualSettings(deps.db, { enabled: true, multiplier: 1, floorUsd: 10 }, NOW)).rejects.toThrow(/multiplier must be above 1/)
  await expect(setUnusualSettings(deps.db, { enabled: true, multiplier: 3, floorUsd: -1 }, NOW)).rejects.toThrow(/floor must be 0 or more/)
})
