// Envelope encryption with WebCrypto, so it runs on Node, Bun, and Workers.
// Each secret has its own 256-bit data key. The master key encrypts ("wraps") the data key.
// Stored strings are base64 of: 12-byte IV, then AES-GCM output.

export interface MasterKey {
  wrap(dataKey: Uint8Array): Promise<string>
  unwrap(wrapped: string): Promise<Uint8Array>
}

const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u))
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))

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
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: raw.slice(0, 12) }, key, raw.slice(12)))
}

export function newMasterKeyBase64(): string {
  return b64(crypto.getRandomValues(new Uint8Array(32)))
}

export async function envMasterKey(base64Key: string): Promise<MasterKey> {
  const raw = unb64(base64Key.trim())
  if (raw.length !== 32) throw new Error('GW_MASTER_KEY must be 32 bytes, base64 encoded. Make one with: openssl rand -base64 32')
  const key = await aesKey(raw)
  return { wrap: (dataKey) => seal(key, dataKey), unwrap: (wrapped) => open(key, wrapped) }
}

export async function encryptSecret(mk: MasterKey, plaintext: string) {
  const dataKey = crypto.getRandomValues(new Uint8Array(32))
  const ciphertext = await seal(await aesKey(dataKey), new TextEncoder().encode(plaintext))
  return { ciphertext, wrapped_key: await mk.wrap(dataKey), last4: plaintext.slice(-4) }
}

export async function decryptSecret(mk: MasterKey, row: { ciphertext: string; wrapped_key: string }): Promise<string> {
  const dataKey = await mk.unwrap(row.wrapped_key)
  return new TextDecoder().decode(await open(await aesKey(dataKey), row.ciphertext))
}
