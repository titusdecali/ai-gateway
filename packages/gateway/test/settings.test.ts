import { expect, test } from 'vitest'
import { getSetting, setSetting, SETTING_DEFAULTS } from '../src/settings'
import { makeTestDb } from './helpers'

test('a setting that was never saved returns its default', async () => {
  const db = await makeTestDb()
  expect(await getSetting(db, 'tiers.thresholds')).toEqual(SETTING_DEFAULTS['tiers.thresholds'])
  expect(await getSetting(db, 'scores.feed')).toBe('off')
  expect(await getSetting(db, 'catalog.last_sync')).toBeNull()
})

test('a saved setting is returned, and a second save replaces it', async () => {
  const db = await makeTestDb()
  await setSetting(db, 'catalog.auto_approve', { openrouter: true }, 1)
  await setSetting(db, 'catalog.auto_approve', { openai: true }, 2)
  expect(await getSetting(db, 'catalog.auto_approve')).toEqual({ openai: true })
  const rows = await db.selectFrom('settings').selectAll().execute()
  expect(rows).toEqual([{ key: 'catalog.auto_approve', value: '{"openai":true}', updated_at: 2 }])
})

test('a stored value that is not JSON returns the default', async () => {
  const db = await makeTestDb()
  await db.insertInto('settings').values({ key: 'scores.feed', value: '{broken', updated_at: 1 }).execute()
  expect(await getSetting(db, 'scores.feed')).toBe('off')
})

test('changing a returned default does not change the default', async () => {
  const db = await makeTestDb()
  const first = await getSetting(db, 'catalog.auto_approve')
  first.openrouter = true
  expect(await getSetting(db, 'catalog.auto_approve')).toEqual({})
})
