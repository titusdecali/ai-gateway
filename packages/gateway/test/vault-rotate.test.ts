import { expect, test } from 'vitest'
import { rotateMasterKey } from '../src/vault-rotate'
import { decryptSecret, encryptSecret, envMasterKey, newMasterKeyBase64, type MasterKey } from '../src/vault'
import { makeTestDb } from './helpers'

async function seed(mk: MasterKey) {
  const db = await makeTestDb()
  const add = (id: string, provider: string, enc: Awaited<ReturnType<typeof encryptSecret>>) =>
    db.insertInto('provider_keys').values({ id, provider, label: id, ...enc, status: 'active', drain_until: null, created_at: 1 }).execute()
  await add('k-old', 'openrouter', await encryptSecret(mk, 'sk-old-format-0001'))
  await add('k-new', 'openai', await encryptSecret(mk, 'sk-new-format-0002', { id: 'k-new', provider: 'openai' }))
  return db
}
const read = async (db: Awaited<ReturnType<typeof makeTestDb>>, mk: MasterKey, id: string) =>
  decryptSecret(mk, await db.selectFrom('provider_keys').selectAll().where('id', '=', id).executeTakeFirstOrThrow())

test('re-wraps every data key, and moves old-format rows to version 2', async () => {
  const oldKey = await envMasterKey(newMasterKeyBase64())
  const newKey = await envMasterKey(newMasterKeyBase64())
  const db = await seed(oldKey)
  const before = await db.selectFrom('provider_keys').selectAll().orderBy('id').execute()

  expect(await rotateMasterKey(db, oldKey, newKey)).toEqual({ rewrapped: 1, upgraded: 1, alreadyDone: 0 })

  expect(await read(db, newKey, 'k-old')).toBe('sk-old-format-0001')
  expect(await read(db, newKey, 'k-new')).toBe('sk-new-format-0002')
  await expect(read(db, oldKey, 'k-new')).rejects.toThrow()
  await expect(read(db, oldKey, 'k-old')).rejects.toThrow()
  const after = await db.selectFrom('provider_keys').selectAll().orderBy('id').execute()
  expect(after.map((r) => r.ciphertext.startsWith('v2:'))).toEqual([true, true])
  // Rotation changes only the secret columns.
  expect(after.map(({ ciphertext, wrapped_key, ...rest }) => rest)).toEqual(before.map(({ ciphertext, wrapped_key, ...rest }) => rest))
  // A row that was already version 2 keeps its secret ciphertext. Only its wrapped key changes.
  // Rows are ordered by id: k-new, then k-old.
  expect(after[0]!.ciphertext).toBe(before[0]!.ciphertext)
  expect(after[0]!.wrapped_key).not.toBe(before[0]!.wrapped_key)
  expect(after[1]!.ciphertext).not.toBe(before[1]!.ciphertext)
})

test('running it again after it finished changes nothing and reports the rows as done', async () => {
  const oldKey = await envMasterKey(newMasterKeyBase64())
  const newKey = await envMasterKey(newMasterKeyBase64())
  const db = await seed(oldKey)
  await rotateMasterKey(db, oldKey, newKey)
  const mid = await db.selectFrom('provider_keys').selectAll().orderBy('id').execute()
  expect(await rotateMasterKey(db, oldKey, newKey)).toEqual({ rewrapped: 0, upgraded: 0, alreadyDone: 2 })
  expect(await db.selectFrom('provider_keys').selectAll().orderBy('id').execute()).toEqual(mid)
})

test('a row that neither key can read stops the run and writes nothing', async () => {
  const oldKey = await envMasterKey(newMasterKeyBase64())
  const newKey = await envMasterKey(newMasterKeyBase64())
  const db = await seed(oldKey)
  const stranger = await encryptSecret(await envMasterKey(newMasterKeyBase64()), 'sk-stranger-0003', { id: 'k-x', provider: 'openai' })
  await db.insertInto('provider_keys').values({ id: 'k-x', provider: 'openai', label: 'x', ...stranger, status: 'active', drain_until: null, created_at: 1 }).execute()
  const before = await db.selectFrom('provider_keys').selectAll().orderBy('id').execute()
  const err = await rotateMasterKey(db, oldKey, newKey).then(() => null, (e: unknown) => e as Error)
  expect(err?.message).toContain('k-x')
  expect(err?.message).not.toContain('sk-')
  expect(await db.selectFrom('provider_keys').selectAll().orderBy('id').execute()).toEqual(before)
})

test('a table with no rows is fine', async () => {
  const db = await makeTestDb()
  const k = await envMasterKey(newMasterKeyBase64())
  expect(await rotateMasterKey(db, k, k)).toEqual({ rewrapped: 0, upgraded: 0, alreadyDone: 0 })
})

test('includes the old key unwrap error message when both keys fail', async () => {
  const stranger = await envMasterKey(newMasterKeyBase64())
  const newKey = await envMasterKey(newMasterKeyBase64())
  const db = await makeTestDb()
  const enc = await encryptSecret(stranger, 'sk-0001', { id: 'k-ok', provider: 'openai' })
  await db.insertInto('provider_keys').values({ id: 'k-ok', provider: 'openai', label: 'ok', ...enc, status: 'active', drain_until: null, created_at: 1 }).execute()

  const oldKey = {
    unwrap: async () => { throw Error('KMS timeout') },
    wrap: async () => '',
    forget: undefined,
  } as unknown as MasterKey

  const err = await rotateMasterKey(db, oldKey, newKey).then(() => null, (e: unknown) => e as Error)
  expect(err).not.toBeNull()
  expect(err?.message).toContain('KMS timeout')
})
