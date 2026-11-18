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
  // The unwrapped data keys must differ too, not only the wrapped strings.
  const hex = (u: Uint8Array) => Array.from(u, (x) => x.toString(16).padStart(2, '0')).join('')
  expect(hex(await mk.unwrap(a.wrapped_key))).not.toBe(hex(await mk.unwrap(b.wrapped_key)))
})

test('a different master key cannot decrypt', async () => {
  const row = await encryptSecret(await envMasterKey(newMasterKeyBase64()), 'secret')
  await expect(decryptSecret(await envMasterKey(newMasterKeyBase64()), row)).rejects.toThrow()
})

test('a master key that is not 32 bytes is refused', async () => {
  await expect(envMasterKey(btoa('short'))).rejects.toThrow(/32 bytes/)
})

test('a secret shorter than 12 characters has an empty last4 and still round-trips', async () => {
  const mk = await envMasterKey(newMasterKeyBase64())
  const row = await encryptSecret(mk, '12345678901')
  expect(row.last4).toBe('')
  expect(await decryptSecret(mk, row)).toBe('12345678901')
})

test('a secret of 12 characters keeps its last 4', async () => {
  const mk = await envMasterKey(newMasterKeyBase64())
  const row = await encryptSecret(mk, '123456789012')
  expect(row.last4).toBe('9012')
})

test('an empty secret is refused', async () => {
  const mk = await envMasterKey(newMasterKeyBase64())
  await expect(encryptSecret(mk, '')).rejects.toThrow('Cannot encrypt an empty secret.')
})

test('a master key that is not valid base64 gets the same error and does not echo the input', async () => {
  const err = await envMasterKey('not base64!!').then(() => null, (e: unknown) => e as Error)
  expect(err).not.toBeNull()
  expect(err?.message).toMatch(/32 bytes/)
  expect(err?.message).not.toContain('not base64')
})

test('a stored value that is too short or not base64 is refused', async () => {
  const mk = await envMasterKey(newMasterKeyBase64())
  const row = await encryptSecret(mk, 'a-long-enough-secret')
  await expect(decryptSecret(mk, { ciphertext: 'AAAA', wrapped_key: row.wrapped_key })).rejects.toThrow(/Invalid sealed value/)
  await expect(decryptSecret(mk, { ciphertext: '***not base64***', wrapped_key: row.wrapped_key })).rejects.toThrow(/Invalid sealed value/)
  await expect(decryptSecret(mk, { ciphertext: row.ciphertext, wrapped_key: 'AAAA' })).rejects.toThrow(/Invalid sealed value/)
})

test('mixing the ciphertext of one row with the wrapped key of another fails', async () => {
  const mk = await envMasterKey(newMasterKeyBase64())
  const a = await encryptSecret(mk, 'first-secret-value')
  const b = await encryptSecret(mk, 'second-secret-value')
  await expect(decryptSecret(mk, { ciphertext: a.ciphertext, wrapped_key: b.wrapped_key })).rejects.toThrow()
})

test('a changed byte in the ciphertext fails', async () => {
  const mk = await envMasterKey(newMasterKeyBase64())
  const row = await encryptSecret(mk, 'first-secret-value')
  const bytes = Uint8Array.from(atob(row.ciphertext), (c) => c.charCodeAt(0))
  const last = bytes.length - 1
  bytes[last] = (bytes[last] ?? 0) ^ 1
  const tampered = btoa(String.fromCharCode(...bytes))
  await expect(decryptSecret(mk, { ciphertext: tampered, wrapped_key: row.wrapped_key })).rejects.toThrow()
})

test('non-ASCII secrets round-trip', async () => {
  const mk = await envMasterKey(newMasterKeyBase64())
  const secret = 'kéy-🔑-값-1234567'
  expect(await decryptSecret(mk, await encryptSecret(mk, secret))).toBe(secret)
})

test('a changed wrapped_key byte is rejected', async () => {
  const mk = await envMasterKey(newMasterKeyBase64())
  const row = await encryptSecret(mk, 'first-secret-value')
  const bytes = Uint8Array.from(atob(row.wrapped_key), (c) => c.charCodeAt(0))
  const last = bytes.length - 1
  bytes[last] = (bytes[last] ?? 0) ^ 1
  const tampered = btoa(String.fromCharCode(...bytes))
  await expect(decryptSecret(mk, { ciphertext: row.ciphertext, wrapped_key: tampered })).rejects.toThrow()
})
