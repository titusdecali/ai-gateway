import { expect, test } from 'vitest'
import type { GatewayError } from '../src/errors'
import { authenticate, createToken, hashToken, namespaceAllowed } from '../src/tokens'
import { makeTestDb } from './helpers'

const NOW = 1_700_000_000_000
const human = { label: 'laptop', actorType: 'human' as const, actorId: 'u1', allowedNamespaces: ['billing.*'] }
const codeOf = async (p: Promise<unknown>) => p.then(() => 'no error', (e: GatewayError) => e.code)

test('created token starts with gw_, only its hash is stored, and it authenticates', async () => {
  const db = await makeTestDb()
  await db.insertInto('users').values({ id: 'u1', email: 'ada@example.com', name: 'Ada', role: 'admin', created_at: 1, disabled_at: null }).execute()
  const { id, token } = await createToken(db, human, NOW)
  expect(token).toMatch(/^gw_[A-Za-z0-9_-]{43}$/)
  const row = await db.selectFrom('gateway_tokens').selectAll().executeTakeFirstOrThrow()
  expect(JSON.stringify(row)).not.toContain(token)
  expect(row.token_hash).toBe(await hashToken(token))
  const a = await authenticate(db, `Bearer ${token}`, NOW)
  expect(a).toMatchObject({ id, actorType: 'human', actorId: 'u1', ownerId: null, allowedNamespaces: ['billing.*'], allowedTiers: null })
})

test('agent token needs an owner and carries it', async () => {
  const db = await makeTestDb()
  await expect(createToken(db, { ...human, actorType: 'agent', actorId: 'ci-bot' }, NOW)).rejects.toThrow(/owner/)
  await db.insertInto('users').values({ id: 'u1', email: 'u1@example.com', name: 'U1', role: 'admin', created_at: NOW }).execute()
  const { token } = await createToken(db, { ...human, actorType: 'agent', actorId: 'ci-bot', ownerId: 'u1' }, NOW)
  expect(await authenticate(db, `Bearer ${token}`, NOW)).toMatchObject({ actorType: 'agent', actorId: 'ci-bot', ownerId: 'u1' })
})

test('bad headers, unknown tokens, and revoked tokens are token_invalid', async () => {
  const db = await makeTestDb()
  await db.insertInto('users').values({ id: 'u1', email: 'ada@example.com', name: 'Ada', role: 'admin', created_at: 1, disabled_at: null }).execute()
  const { id, token } = await createToken(db, human, NOW)
  expect(await codeOf(authenticate(db, undefined, NOW))).toBe('token_invalid')
  expect(await codeOf(authenticate(db, token, NOW))).toBe('token_invalid')            // no "Bearer "
  expect(await codeOf(authenticate(db, 'Bearer sk-not-ours', NOW))).toBe('token_invalid')
  expect(await codeOf(authenticate(db, 'Bearer gw_' + 'a'.repeat(43), NOW))).toBe('token_invalid')
  await db.updateTable('gateway_tokens').set({ revoked_at: NOW }).where('id', '=', id).execute()
  expect(await codeOf(authenticate(db, `Bearer ${token}`, NOW))).toBe('token_invalid')
})

test('expired token is token_expired', async () => {
  const db = await makeTestDb()
  await db.insertInto('users').values({ id: 'u1', email: 'ada@example.com', name: 'Ada', role: 'admin', created_at: 1, disabled_at: null }).execute()
  const { token } = await createToken(db, { ...human, expiresAt: NOW + 1000 }, NOW)
  expect(await codeOf(authenticate(db, `Bearer ${token}`, NOW + 999))).toBe('no error')
  expect(await codeOf(authenticate(db, `Bearer ${token}`, NOW + 1000))).toBe('token_expired')
})

test.each([
  [['*'], 'anything.here', true],
  [['billing.*'], 'billing', true],
  [['billing.*'], 'billing.invoice-summary', true],
  [['billing.*'], 'billing.a.b', true],
  [['billing.*'], 'billingx', false],
  [['billing.*'], 'support.chat', false],
  [['billing.invoice-summary'], 'billing.invoice-summary', true],
  [['billing.invoice-summary'], 'billing.invoice-summary.x', false],
  [['billing.*', 'support.chat'], 'support.chat', true],
  [[], 'billing', false],
])('namespaceAllowed(%j, %s) = %s', (patterns, ns, want) => { expect(namespaceAllowed(patterns, ns)).toBe(want) })

test('a token stops working when its user is turned off, and an agent token when its owner is', async () => {
  const db = await makeTestDb()
  await db.insertInto('users').values({ id: 'eve', email: 'eve@example.com', name: 'Eve', role: 'engineer', created_at: 1, disabled_at: null }).execute()
  const own = await createToken(db, { label: 'laptop', actorType: 'human', actorId: 'eve', allowedNamespaces: ['*'] }, 1)
  const bot = await createToken(db, { label: 'ci', actorType: 'agent', actorId: 'ci-bot', ownerId: 'eve', allowedNamespaces: ['*'] }, 1)
  const check = (t: string) => authenticate(db, `Bearer ${t}`, 2).then(() => 'ok', (e: { code: string }) => e.code)
  expect(await check(own.token)).toBe('ok')
  expect(await check(bot.token)).toBe('ok')
  await db.updateTable('users').set({ disabled_at: 5 }).where('id', '=', 'eve').execute()
  expect(await check(own.token)).toBe('token_invalid')
  expect(await check(bot.token)).toBe('token_invalid')
  await db.updateTable('users').set({ disabled_at: null }).where('id', '=', 'eve').execute()
  expect(await check(own.token)).toBe('ok')
  expect(await check(bot.token)).toBe('ok')
  // A token whose user row is gone has nobody answering for it.
  await db.deleteFrom('users').where('id', '=', 'eve').execute()
  expect(await check(own.token)).toBe('token_invalid')
  expect(await check(bot.token)).toBe('token_invalid')
})
