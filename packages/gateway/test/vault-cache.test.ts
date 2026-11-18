import { afterEach, expect, test, vi } from 'vitest'
import { cachedMasterKey, DATA_KEY_CACHE_MAX_ENTRIES, DATA_KEY_CACHE_TTL_MS } from '../src/vault-cache'
import { awsKmsMasterKey, KMS_TIMEOUT_MS } from '../src/vault-kms'
import type { MasterKey } from '../src/vault'

afterEach(() => { vi.restoreAllMocks() })

const ctx = { id: 'row-1', provider: 'openrouter' }
function counting() {
  let unwraps = 0
  const mk: MasterKey = {
    driver: 'aws-kms',
    wrap: async () => 'v2:aws-kms:abc',
    unwrap: async (w) => { unwraps++; return new Uint8Array(32).fill(w.length % 250) },
  }
  return { mk, unwraps: () => unwraps }
}

test('an unwrapped data key is kept for a short time, so a call needs no key-store request each time', async () => {
  let t = 1000
  const { mk, unwraps } = counting()
  const c = cachedMasterKey(mk, () => t)
  await c.unwrap('v2:aws-kms:one', ctx)
  await c.unwrap('v2:aws-kms:one', ctx)
  expect(unwraps()).toBe(1)
  t += DATA_KEY_CACHE_TTL_MS - 1
  await c.unwrap('v2:aws-kms:one', ctx)
  expect(unwraps()).toBe(1)
  t += 2
  await c.unwrap('v2:aws-kms:one', ctx)
  expect(unwraps()).toBe(2)
})

test('the cache is keyed by the wrapped value and its row, and forget clears one entry', async () => {
  const { mk, unwraps } = counting()
  const c = cachedMasterKey(mk, () => 0)
  await c.unwrap('v2:aws-kms:one', ctx)
  await c.unwrap('v2:aws-kms:two', ctx)
  await c.unwrap('v2:aws-kms:one', { id: 'row-2', provider: 'openrouter' })
  expect(unwraps()).toBe(3)
  c.forget!('v2:aws-kms:one')
  await c.unwrap('v2:aws-kms:one', ctx)
  await c.unwrap('v2:aws-kms:two', ctx)
  expect(unwraps()).toBe(4)
})

test('the cache holds at most 500 entries and drops the oldest', async () => {
  const { mk, unwraps } = counting()
  const c = cachedMasterKey(mk, () => 0)
  for (let i = 0; i < DATA_KEY_CACHE_MAX_ENTRIES + 1; i++) await c.unwrap(`v2:aws-kms:${i}`, ctx)
  expect(unwraps()).toBe(DATA_KEY_CACHE_MAX_ENTRIES + 1)
  await c.unwrap('v2:aws-kms:0', ctx) // dropped, so asked again
  expect(unwraps()).toBe(DATA_KEY_CACHE_MAX_ENTRIES + 2)
  await c.unwrap(`v2:aws-kms:${DATA_KEY_CACHE_MAX_ENTRIES}`, ctx) // newest, still kept
  expect(unwraps()).toBe(DATA_KEY_CACHE_MAX_ENTRIES + 2)
})

test('a failed unwrap is not cached', async () => {
  let n = 0
  const mk: MasterKey = { driver: 'aws-kms', wrap: async () => 'x', unwrap: async () => { n++; throw new Error('down') } }
  const c = cachedMasterKey(mk, () => 0)
  await expect(c.unwrap('v2:aws-kms:a', ctx)).rejects.toThrow('down')
  await expect(c.unwrap('v2:aws-kms:a', ctx)).rejects.toThrow('down')
  expect(n).toBe(2)
})

test('every KMS request carries a 5 second time limit', async () => {
  expect(KMS_TIMEOUT_MS).toBe(5000)
  const spy = vi.spyOn(AbortSignal, 'timeout')
  const signals: (AbortSignal | null | undefined)[] = []
  const fetchFn = (async (_u: unknown, init?: RequestInit) => {
    signals.push(init?.signal)
    throw new DOMException('timed out', 'TimeoutError')
  }) as unknown as typeof fetch
  const mk = awsKmsMasterKey({ keyArn: 'arn:aws:kms:us-east-2:111122223333:key/1234abcd-12ab-34cd-56ef-1234567890ab', accessKeyId: 'AKIAEXAMPLE', secretAccessKey: 'example-secret-access-key', fetch: fetchFn })
  await expect(mk.wrap(new Uint8Array(32), ctx)).rejects.toThrow('AWS KMS Encrypt could not be reached.')
  expect(spy).toHaveBeenCalledWith(KMS_TIMEOUT_MS)
  expect(signals[0]).toBeInstanceOf(AbortSignal)
})

test('retiring or deleting a key row clears its cached data key', async () => {
  const { retireKey, deleteKey } = await import('../src/admin/access')
  const { makeTestDb } = await import('./helpers')
  const db = await makeTestDb()
  const forgotten: string[] = []
  const mk = { forget: (w: string) => { forgotten.push(w) } }
  await db.insertInto('provider_keys').values({ id: 'k1', provider: 'openrouter', label: 'a', ciphertext: 'c', wrapped_key: 'w1', last4: '', status: 'active', drain_until: null, created_at: 1 }).execute()
  await retireKey(db, 'k1', mk)
  await deleteKey(db, 'k1', mk)
  expect(forgotten).toEqual(['w1', 'w1'])
})
