import { expect, test } from 'vitest'
import { decryptSecret, encryptSecret, envMasterKey, newMasterKeyBase64 } from '../src/vault'

const ctx = { id: 'row-1', provider: 'openrouter' }

test('a row written with a context has version markers and reads back', async () => {
  const mk = await envMasterKey(newMasterKeyBase64())
  const row = await encryptSecret(mk, 'sk-or-v1-abcdef123456', ctx)
  expect(row.ciphertext.startsWith('v2:')).toBe(true)
  expect(row.wrapped_key.startsWith('v2:env:')).toBe(true)
  expect(row.last4).toBe('3456')
  expect(await decryptSecret(mk, { ...row, ...ctx })).toBe('sk-or-v1-abcdef123456')
})

// This row was written by the code of Plans 1 to 6, with the master key 0x00..0x1f.
const LEGACY = {
  masterKey: 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=',
  plaintext: 'sk-or-v1-legacy-fixture-1234',
  ciphertext: 'WxQm4iDgDX3cOcVpTkbNG6fk3Rf7DwQGH91jt7RC+OqEQc9gyGik7uArcLrwL11EXOFfE+DmsxQ=',
  wrapped_key: 'Tudlop/FDDKpSUxXzrUzXaYEPnDqn7vuHDUPlDHeshwEIgubpiYwcI/YDo8OY4h1W6KxP7JDb4zrxFrq',
}

test('a row in the old format still decrypts, with or without an id and provider', async () => {
  const mk = await envMasterKey(LEGACY.masterKey)
  expect(await decryptSecret(mk, LEGACY)).toBe(LEGACY.plaintext)
  expect(await decryptSecret(mk, { ...LEGACY, ...ctx })).toBe(LEGACY.plaintext)
})

test('a row written without a context uses the old format', async () => {
  const mk = await envMasterKey(newMasterKeyBase64())
  const row = await encryptSecret(mk, 'sk-legacy-style-0000')
  expect(row.ciphertext.startsWith('v2:')).toBe(false)
  expect(row.wrapped_key.startsWith('v2:')).toBe(false)
})

test('a row moved to another row id or another provider does not decrypt', async () => {
  const mk = await envMasterKey(newMasterKeyBase64())
  const row = await encryptSecret(mk, 'sk-or-v1-abcdef123456', ctx)
  await expect(decryptSecret(mk, { ...row, id: 'row-2', provider: 'openrouter' })).rejects.toThrow()
  await expect(decryptSecret(mk, { ...row, id: 'row-1', provider: 'openai' })).rejects.toThrow()
})

test('swapping the whole secret of one row into another row fails', async () => {
  const mk = await envMasterKey(newMasterKeyBase64())
  const a = await encryptSecret(mk, 'sk-first-secret-0000', { id: 'a', provider: 'openrouter' })
  await expect(decryptSecret(mk, { ...a, id: 'b', provider: 'openrouter' })).rejects.toThrow()
})

test('a version 2 row needs its id and provider', async () => {
  const mk = await envMasterKey(newMasterKeyBase64())
  const row = await encryptSecret(mk, 'sk-or-v1-abcdef123456', ctx)
  await expect(decryptSecret(mk, row)).rejects.toThrow(/id and provider/)
})

test('a row that mixes the two formats is refused', async () => {
  const mk = await envMasterKey(newMasterKeyBase64())
  const v2 = await encryptSecret(mk, 'sk-or-v1-abcdef123456', ctx)
  const old = await encryptSecret(mk, 'sk-or-v1-abcdef123456')
  await expect(decryptSecret(mk, { ciphertext: v2.ciphertext, wrapped_key: old.wrapped_key, ...ctx })).rejects.toThrow(/formats/)
  await expect(decryptSecret(mk, { ciphertext: old.ciphertext, wrapped_key: v2.wrapped_key, ...ctx })).rejects.toThrow(/formats/)
})

test('a different master key cannot read a version 2 row', async () => {
  const row = await encryptSecret(await envMasterKey(newMasterKeyBase64()), 'sk-or-v1-abcdef123456', ctx)
  await expect(decryptSecret(await envMasterKey(newMasterKeyBase64()), { ...row, ...ctx })).rejects.toThrow()
})

test('a changed byte in a version 2 secret fails', async () => {
  const mk = await envMasterKey(newMasterKeyBase64())
  const row = await encryptSecret(mk, 'sk-or-v1-abcdef123456', ctx)
  const bytes = Uint8Array.from(atob(row.ciphertext.slice(3)), (c) => c.charCodeAt(0))
  bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 1
  const tampered = 'v2:' + btoa(String.fromCharCode(...bytes))
  await expect(decryptSecret(mk, { ...row, ciphertext: tampered, ...ctx })).rejects.toThrow()
})

test('a wrapped key from another driver names the problem', async () => {
  const mk = await envMasterKey(newMasterKeyBase64())
  await expect(mk.unwrap('v2:aws-kms:AAAA', ctx)).rejects.toThrow(/aws-kms.*GW_MASTER_KEY/)
})

test('the master key reports its driver', async () => {
  expect((await envMasterKey(newMasterKeyBase64())).driver).toBe('env')
})
