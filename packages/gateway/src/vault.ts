// Envelope encryption with WebCrypto, so it runs on Node, Bun, and Workers.
// Each secret has its own 256-bit data key. The master key encrypts ("wraps") the data key.
//
// Two stored formats:
// - Old (Plans 1 to 6): base64 of a 12-byte IV, then AES-GCM output. No additional authenticated data.
// - Version 2: "v2:" then base64 of the same layout, with the provider key's row id and provider
//   name as additional authenticated data. A secret copied into another row no longer decrypts.
//   A wrapped data key is "v2:<driver>:<base64>". The driver says which master key wrote it.
// Rows in the old format keep working. `rotate-master-key` moves them to version 2.

/** Which master key wraps the data keys. It is part of a version 2 wrapped key. */
export type MasterKeyDriver = 'env' | 'aws-kms' | 'gcp-kms'

/** Names the row a secret belongs to. Both parts are bound to the secret as additional authenticated data. */
export interface SecretContext { id: string; provider: string }

export interface MasterKey {
  readonly driver: MasterKeyDriver
  /** Without a context, the old format is written. Only the `env` driver can do that. */
  wrap(dataKey: Uint8Array, context?: SecretContext): Promise<string>
  unwrap(wrapped: string, context?: SecretContext): Promise<Uint8Array>
  /** Drops a cached data key. Called when a key row is retired, deleted, or moved to another master key. */
  forget?(wrapped: string): void
}

const V2 = 'v2:'

/** The bytes bound to a secret as additional authenticated data. KMS drivers send the same bytes or fields. */
export function contextBytes(c: SecretContext): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(['ai-gateway/provider-key', c.id, c.provider]))
}

export const isV2 = (stored: string) => stored.startsWith(V2)

/** "v2:<driver>:<base64>". */
export function packWrapped(driver: MasterKeyDriver, raw: Uint8Array): string {
  return `${V2}${driver}:${b64(raw)}`
}

/** Reads a version 2 wrapped key written by `driver`. An old-format or other-driver value is refused with a message that says why. */
export function unpackWrapped(driver: MasterKeyDriver, wrapped: string): Uint8Array {
  const m = /^v2:([a-z-]+):(.*)$/s.exec(wrapped)
  if (!m) throw new Error(wrapped.startsWith(V2) ? 'Invalid sealed value.' : `This secret is in the old format, which the ${driver} master key cannot read. Run rotate-master-key with the old GW_MASTER_KEY to move it.`)
  if (m[1] !== driver) throw new Error(`This secret is wrapped by the ${m[1]} master key, but GW_MASTER_KEY uses ${driver}. Use the GW_MASTER_KEY that wrote it, or run rotate-master-key.`)
  const raw = unb64(m[2]!)
  if (!raw) throw new Error('Invalid sealed value.')
  return raw
}


export const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u))
// Returns null for input that is not valid base64. The error never carries the input.
export function unb64(s: string): Uint8Array | null {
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

async function sealRaw(key: CryptoKey, data: Uint8Array, aad?: Uint8Array): Promise<Uint8Array> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const params: AesGcmParams = aad ? { name: 'AES-GCM', iv, additionalData: aad.slice() } : { name: 'AES-GCM', iv }
  const out = new Uint8Array(await crypto.subtle.encrypt(params, key, data.slice()))
  const joined = new Uint8Array(iv.length + out.length)
  joined.set(iv); joined.set(out, iv.length)
  return joined
}

async function openRaw(key: CryptoKey, raw: Uint8Array | null, aad?: Uint8Array): Promise<Uint8Array> {
  if (!raw || raw.length < MIN_SEALED_BYTES) throw new Error('Invalid sealed value.')
  const iv = raw.slice(0, 12)
  const params: AesGcmParams = aad ? { name: 'AES-GCM', iv, additionalData: aad.slice() } : { name: 'AES-GCM', iv }
  return new Uint8Array(await crypto.subtle.decrypt(params, key, raw.slice(12)))
}

export function newMasterKeyBase64(): string {
  return b64(crypto.getRandomValues(new Uint8Array(32)))
}

export async function envMasterKey(base64Key: string): Promise<MasterKey> {
  const raw = unb64(base64Key.trim())
  if (!raw || raw.length !== 32) throw new Error(BAD_MASTER_KEY)
  const key = await aesKey(raw)
  return {
    driver: 'env',
    async wrap(dataKey, context) {
      if (!context) return b64(await sealRaw(key, dataKey))
      return packWrapped('env', await sealRaw(key, dataKey, contextBytes(context)))
    },
    async unwrap(wrapped, context) {
      if (!isV2(wrapped)) return openRaw(key, unb64(wrapped)) // Old format: no context.
      if (!context) throw new Error('The row id and provider are needed to read this secret.')
      return openRaw(key, unpackWrapped('env', wrapped), contextBytes(context))
    },
  }
}

/**
 * Encrypts one secret. With a `context` (the row's id and provider), the version 2 format is written.
 * Without one, the old format is written, which only the `env` master key can do. New code should pass a context.
 */
export async function encryptSecret(mk: MasterKey, plaintext: string, context?: SecretContext) {
  if (plaintext.length === 0) throw new Error('Cannot encrypt an empty secret.')
  const dataKey = crypto.getRandomValues(new Uint8Array(32))
  const sealed = await sealRaw(await aesKey(dataKey), new TextEncoder().encode(plaintext), context && contextBytes(context))
  return {
    ciphertext: context ? V2 + b64(sealed) : b64(sealed),
    wrapped_key: await mk.wrap(dataKey, context),
    last4: plaintext.length < LAST4_MIN_SECRET_LENGTH ? '' : plaintext.slice(-4),
  }
}

/** Reads one secret. A version 2 row needs `id` and `provider`. An old-format row ignores them. */
export async function decryptSecret(mk: MasterKey, row: { ciphertext: string; wrapped_key: string; id?: string; provider?: string }): Promise<string> {
  const v2 = isV2(row.ciphertext)
  if (v2 !== isV2(row.wrapped_key)) throw new Error('This row mixes the old and the version 2 formats.')
  if (!v2) {
    const dataKey = await mk.unwrap(row.wrapped_key)
    return new TextDecoder().decode(await openRaw(await aesKey(dataKey), unb64(row.ciphertext)))
  }
  if (typeof row.id !== 'string' || typeof row.provider !== 'string') throw new Error('The row id and provider are needed to read this secret.')
  const context = { id: row.id, provider: row.provider }
  const dataKey = await mk.unwrap(row.wrapped_key, context)
  return new TextDecoder().decode(await openRaw(await aesKey(dataKey), unb64(row.ciphertext.slice(V2.length)), contextBytes(context)))
}
