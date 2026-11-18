// Envelope encryption with WebCrypto, so it runs on Node, Bun, and Workers.
// Each secret has its own 256-bit data key. The master key encrypts ("wraps") the data key.
// Stored strings are base64 of: 12-byte IV, then AES-GCM output.

export interface MasterKey {
  wrap(dataKey: Uint8Array): Promise<string>
  unwrap(wrapped: string): Promise<Uint8Array>
}

const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u))
// Returns null for input that is not valid base64. The error never carries the input.
function unb64(s: string): Uint8Array | null {
  try {
    return Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
  } catch {
    return null
  }
}

// 12-byte IV plus 16-byte AES-GCM tag. Any shorter sealed value is invalid.
const MIN_SEALED_BYTES = 28
// Below this length, 4 characters are a third or more of the secret, so last4 is left empty.
const LAST4_MIN_SECRET_LENGTH = 12
const BAD_MASTER_KEY = 'GW_MASTER_KEY must be 32 bytes, base64 encoded. Make one with: openssl rand -base64 32'

async function aesKey(raw: Uint8Array): Promise<CryptoKey> {
  // slice() copies into a plain ArrayBuffer, which the WebCrypto types require.
  return crypto.subtle.importKey('raw', raw.slice(), 'AES-GCM', false, ['encrypt', 'decrypt'])
}

async function seal(key: CryptoKey, data: Uint8Array): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const out = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, data.slice()))
  const joined = new Uint8Array(iv.length + out.length)
  joined.set(iv); joined.set(out, iv.length)
  return b64(joined)
}

async function open(key: CryptoKey, sealed: string): Promise<Uint8Array> {
  const raw = unb64(sealed)
  if (!raw || raw.length < MIN_SEALED_BYTES) throw new Error('Invalid sealed value.')
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: raw.slice(0, 12) }, key, raw.slice(12)))
}

export function newMasterKeyBase64(): string {
  return b64(crypto.getRandomValues(new Uint8Array(32)))
}

export async function envMasterKey(base64Key: string): Promise<MasterKey> {
  const raw = unb64(base64Key.trim())
  if (!raw || raw.length !== 32) throw new Error(BAD_MASTER_KEY)
  const key = await aesKey(raw)
  return { wrap: (dataKey) => seal(key, dataKey), unwrap: (wrapped) => open(key, wrapped) }
}

export async function encryptSecret(mk: MasterKey, plaintext: string) {
  if (plaintext.length === 0) throw new Error('Cannot encrypt an empty secret.')
  const dataKey = crypto.getRandomValues(new Uint8Array(32))
  const ciphertext = await seal(await aesKey(dataKey), new TextEncoder().encode(plaintext))
  return { ciphertext, wrapped_key: await mk.wrap(dataKey), last4: plaintext.length < LAST4_MIN_SECRET_LENGTH ? '' : plaintext.slice(-4) }
}

export async function decryptSecret(mk: MasterKey, row: { ciphertext: string; wrapped_key: string }): Promise<string> {
  const dataKey = await mk.unwrap(row.wrapped_key)
  return new TextDecoder().decode(await open(await aesKey(dataKey), row.ciphertext))
}
