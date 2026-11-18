import { expect, test } from 'vitest'
import { decryptSecret, encryptSecret, envMasterKey, newMasterKeyBase64 } from '../src/vault'

test('round trip, and the stored form does not contain the key', async () => {
  const mk = await envMasterKey(newMasterKeyBase64())
  const row = await encryptSecret(mk, 'sk-or-v1-abcdef123456')
  expect(row.last4).toBe('3456')
  expect(JSON.stringify(row)).not.toContain('abcdef')
  expect(await decryptSecret(mk, row)).toBe('sk-or-v1-abcdef123456')
})

test('each secret gets its own data key', async () => {
  const mk = await envMasterKey(newMasterKeyBase64())
  const a = await encryptSecret(mk, 'same'); const b = await encryptSecret(mk, 'same')
  expect(a.wrapped_key).not.toBe(b.wrapped_key)
  expect(a.ciphertext).not.toBe(b.ciphertext)
})

test('a different master key cannot decrypt', async () => {
  const row = await encryptSecret(await envMasterKey(newMasterKeyBase64()), 'secret')
  await expect(decryptSecret(await envMasterKey(newMasterKeyBase64()), row)).rejects.toThrow()
})

test('a master key that is not 32 bytes is refused', async () => {
  await expect(envMasterKey(btoa('short'))).rejects.toThrow(/32 bytes/)
})
