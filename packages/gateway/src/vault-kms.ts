// Master keys held by a cloud key service. The gateway sends each per-secret data key to the service
// to be wrapped and unwrapped. The master key never leaves the service. Every call goes through the
// injected `fetch`, so tests make no network calls and the code runs on Node, Bun, Deno, and Workers.
//
// API shapes were read from these pages:
// - AWS KMS Encrypt:  https://docs.aws.amazon.com/kms/latest/APIReference/API_Encrypt.html
// - AWS KMS Decrypt:  https://docs.aws.amazon.com/kms/latest/APIReference/API_Decrypt.html
// - Cloud KMS encrypt: https://docs.cloud.google.com/kms/docs/reference/rest/v1/projects.locations.keyRings.cryptoKeys/encrypt
// - Cloud KMS decrypt: https://docs.cloud.google.com/kms/docs/reference/rest/v1/projects.locations.keyRings.cryptoKeys/decrypt
// - Service account token: https://developers.google.com/identity/protocols/oauth2/service-account

import { AwsClient } from 'aws4fetch'
import { cachedMasterKey } from './vault-cache'
import { b64, contextBytes, envMasterKey, packWrapped, unb64, unpackWrapped, type MasterKey, type MasterKeyDriver, type SecretContext } from './vault'

const DATA_KEY_BYTES = 32
/** Longest wait for one key-store request. Without it, a hung key store would hold every gateway call. */
export const KMS_TIMEOUT_MS = 5000

function need(context: SecretContext | undefined, driver: MasterKeyDriver): SecretContext {
  if (!context) throw new Error(`The ${driver} master key needs the row id and provider. It cannot read or write the old format.`)
  return context
}

function dataKeyFrom(base64: unknown): Uint8Array {
  const raw = typeof base64 === 'string' ? unb64(base64) : null
  if (!raw || raw.length !== DATA_KEY_BYTES) throw new Error(`The key service answered with a data key that is not ${DATA_KEY_BYTES} bytes.`)
  return raw
}

// ---- AWS KMS

export interface AwsKmsOptions {
  /** Key ARN or alias ARN. The region comes from it. */
  keyArn: string
  accessKeyId: string
  secretAccessKey: string
  sessionToken?: string
  fetch: typeof fetch
}

const KEY_ARN = /^arn:(aws|aws-cn|aws-us-gov):kms:([a-z]{2}(?:-[a-z]+)+-\d):(\d{12}):(?:key|alias)\/[A-Za-z0-9/_-]+$/

export function awsKmsMasterKey(o: AwsKmsOptions): MasterKey {
  const m = KEY_ARN.exec(o.keyArn)
  if (!m) throw new Error('GW_MASTER_KEY aws-kms: needs a key ARN like arn:aws:kms:<region>:<account>:key/<id>.')
  const [, partition, region] = m as unknown as [string, string, string]
  const url = `https://kms.${region}.amazonaws.com${partition === 'aws-cn' ? '.cn' : ''}/`
  // retries: 0 because we only sign. The request goes through the injected fetch.
  const aws = new AwsClient({ accessKeyId: o.accessKeyId, secretAccessKey: o.secretAccessKey, sessionToken: o.sessionToken, service: 'kms', region, retries: 0 })

  const encryptionContext = (c: SecretContext) => ({ purpose: 'ai-gateway provider key', row_id: c.id, provider: c.provider })

  async function call(op: 'Encrypt' | 'Decrypt', body: unknown): Promise<any> {
    const text = JSON.stringify(body)
    let res: Response
    try {
      const signed = await aws.sign(url, { method: 'POST', headers: { 'Content-Type': 'application/x-amz-json-1.1', 'X-Amz-Target': `TrentService.${op}` }, body: text })
      res = await o.fetch(signed.url, { method: 'POST', headers: Object.fromEntries(signed.headers), body: text, signal: AbortSignal.timeout(KMS_TIMEOUT_MS) })
    } catch {
      // The underlying message can name a header or an address. Say only what failed.
      throw new Error(`AWS KMS ${op} could not be reached.`)
    }
    if (!res.ok) {
      let type = ''
      try {
        const t = ((await res.json()) as { __type?: unknown }).__type
        // "com.amazonaws.kms#AccessDeniedException" or "AccessDeniedException". Show a plain name only.
        const name = typeof t === 'string' ? t.split('#').pop()! : ''
        if (/^[A-Za-z0-9]{1,60}$/.test(name)) type = ` (${name})`
      } catch { /* the body is not JSON */ }
      throw new Error(`AWS KMS ${op} failed: HTTP ${res.status}${type}.`)
    }
    try { return await res.json() } catch { throw new Error(`AWS KMS ${op} answered with something that is not JSON.`) }
  }

  return {
    driver: 'aws-kms',
    async wrap(dataKey, context) {
      const c = need(context, 'aws-kms')
      const out = await call('Encrypt', { KeyId: o.keyArn, Plaintext: b64(dataKey), EncryptionContext: encryptionContext(c) })
      const blob = typeof out.CiphertextBlob === 'string' ? unb64(out.CiphertextBlob) : null
      if (!blob || blob.length === 0) throw new Error('AWS KMS Encrypt answered with no ciphertext.')
      return packWrapped('aws-kms', blob)
    },
    async unwrap(wrapped, context) {
      const c = need(context, 'aws-kms')
      const blob = unpackWrapped('aws-kms', wrapped)
      const out = await call('Decrypt', { KeyId: o.keyArn, CiphertextBlob: b64(blob), EncryptionContext: encryptionContext(c) })
      return dataKeyFrom(out.Plaintext)
    },
  }
}

// ---- Google Cloud KMS

export interface GcpKmsOptions {
  /** `projects/<p>/locations/<l>/keyRings/<r>/cryptoKeys/<k>`. The key, not a key version. */
  keyName: string
  /** The text of a service account key file. */
  serviceAccountJson: string
  fetch: typeof fetch
  now?: () => number
}

const KEY_NAME = /^projects\/[A-Za-z0-9][A-Za-z0-9_.:-]*\/locations\/[A-Za-z0-9_-]+\/keyRings\/[A-Za-z0-9_-]+\/cryptoKeys\/[A-Za-z0-9_-]+$/
// The token address Google documents for service accounts. It is fixed here, not read from the key file,
// so a wrong file cannot send the signed request to another host.
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token'
const KMS_SCOPE = 'https://www.googleapis.com/auth/cloudkms'
// A token lives at most one hour. Google allows an assertion to last up to one hour.
const JWT_LIFETIME_S = 3600
// Ask for a new token this long before the old one ends, so a call never starts with a token about to expire.
const TOKEN_REFRESH_MARGIN_MS = 60_000
const BAD_SERVICE_ACCOUNT = 'GCP_SERVICE_ACCOUNT_JSON must be the text of a service account key file, with client_email and private_key.'

const b64url = (u: Uint8Array) => b64(u).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')

export function gcpKmsMasterKey(o: GcpKmsOptions): MasterKey {
  if (!KEY_NAME.test(o.keyName)) throw new Error('GW_MASTER_KEY gcp-kms: needs a key resource name like projects/<project>/locations/<location>/keyRings/<ring>/cryptoKeys/<key>.')
  let account: { client_email: string; private_key: string }
  try {
    const v = JSON.parse(o.serviceAccountJson) as Record<string, unknown>
    if (typeof v?.client_email !== 'string' || typeof v.private_key !== 'string' || !v.client_email || !v.private_key) throw new Error('bad')
    account = { client_email: v.client_email, private_key: v.private_key }
  } catch {
    // The message never holds any of the file's text.
    throw new Error(BAD_SERVICE_ACCOUNT)
  }
  const now = o.now ?? Date.now

  // Only finished values are kept between calls, never a pending promise. A request on Workers must not wait on another request's promise.
  let signingKey: CryptoKey | null = null
  let token: { value: string; expiresAt: number } | null = null

  async function importKey(): Promise<CryptoKey> {
    if (signingKey) return signingKey
    try {
      const body = account.private_key.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, '')
      const der = unb64(body)
      if (!der) throw new Error('bad')
      signingKey = await crypto.subtle.importKey('pkcs8', der.slice(), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign'])
      return signingKey
    } catch {
      throw new Error('The private key in GCP_SERVICE_ACCOUNT_JSON could not be read. It must be a PKCS#8 RSA key.')
    }
  }

  async function accessToken(force = false): Promise<string> {
    if (!force && token && now() < token.expiresAt - TOKEN_REFRESH_MARGIN_MS) return token.value
    const iat = Math.floor(now() / 1000)
    const enc = (v: unknown) => b64url(new TextEncoder().encode(JSON.stringify(v)))
    const signingInput = `${enc({ alg: 'RS256', typ: 'JWT' })}.${enc({ iss: account.client_email, scope: KMS_SCOPE, aud: GOOGLE_TOKEN_URL, iat, exp: iat + JWT_LIFETIME_S })}`
    const signature = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', await importKey(), new TextEncoder().encode(signingInput)))
    const form = new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${signingInput}.${b64url(signature)}` })
    let res: Response
    try {
      res = await o.fetch(GOOGLE_TOKEN_URL, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form.toString(), signal: AbortSignal.timeout(KMS_TIMEOUT_MS) })
    } catch {
      throw new Error('Google sign-in for the service account could not be reached.')
    }
    if (!res.ok) throw new Error(`Google sign-in for the service account failed: HTTP ${res.status}.`)
    const out = (await res.json().catch(() => null)) as { access_token?: unknown; expires_in?: unknown } | null
    if (typeof out?.access_token !== 'string' || typeof out.expires_in !== 'number') throw new Error('Google sign-in for the service account answered with something unexpected.')
    token = { value: out.access_token, expiresAt: now() + out.expires_in * 1000 }
    return token.value
  }

  async function call(op: 'encrypt' | 'decrypt', body: unknown): Promise<any> {
    const url = `https://cloudkms.googleapis.com/v1/${o.keyName}:${op}`
    const send = async (force: boolean) => {
      const bearer = await accessToken(force)
      try {
        return await o.fetch(url, { method: 'POST', headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(KMS_TIMEOUT_MS) })
      } catch {
        throw new Error(`Google Cloud KMS ${op} could not be reached.`)
      }
    }
    let res = await send(false)
    // The token may have been revoked early. Get a new one once.
    if (res.status === 401) res = await send(true)
    if (!res.ok) throw new Error(`Google Cloud KMS ${op} failed: HTTP ${res.status}.`)
    try { return await res.json() } catch { throw new Error(`Google Cloud KMS ${op} answered with something that is not JSON.`) }
  }

  const aad = (c: SecretContext) => b64(contextBytes(c))

  return {
    driver: 'gcp-kms',
    async wrap(dataKey, context) {
      const c = need(context, 'gcp-kms')
      const out = await call('encrypt', { plaintext: b64(dataKey), additionalAuthenticatedData: aad(c) })
      // `name` is the key version that did the work. Check it is a version of our key.
      if (typeof out.name !== 'string' || !out.name.startsWith(`${o.keyName}/`)) throw new Error('Google Cloud KMS answered for a different key than GW_MASTER_KEY names.')
      const blob = typeof out.ciphertext === 'string' ? unb64(out.ciphertext) : null
      if (!blob || blob.length === 0) throw new Error('Google Cloud KMS encrypt answered with no ciphertext.')
      return packWrapped('gcp-kms', blob)
    },
    async unwrap(wrapped, context) {
      const c = need(context, 'gcp-kms')
      const blob = unpackWrapped('gcp-kms', wrapped)
      const out = await call('decrypt', { ciphertext: b64(blob), additionalAuthenticatedData: aad(c) })
      return dataKeyFrom(out.plaintext)
    },
  }
}

// ---- Choosing the master key from GW_MASTER_KEY

export interface MasterKeySources {
  env: Record<string, string | undefined>
  fetch: typeof fetch
  now?: () => number
}

/**
 * `GW_MASTER_KEY` forms:
 * - 32 bytes in base64: the key is held in the environment.
 * - `aws-kms:<key ARN>`: AWS KMS. Credentials come from AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, and AWS_SESSION_TOKEN (optional).
 * - `gcp-kms:<key resource name>`: Google Cloud KMS. The service account key file text comes from GCP_SERVICE_ACCOUNT_JSON.
 * Errors never hold the value of any of these.
 */
export async function masterKeyFromSpec(spec: string, s: MasterKeySources): Promise<MasterKey> {
  const text = spec.trim()
  if (text.startsWith('aws-kms:')) {
    const accessKeyId = s.env.AWS_ACCESS_KEY_ID
    const secretAccessKey = s.env.AWS_SECRET_ACCESS_KEY
    if (!accessKeyId) throw new Error('GW_MASTER_KEY uses aws-kms:, so AWS_ACCESS_KEY_ID must be set.')
    if (!secretAccessKey) throw new Error('GW_MASTER_KEY uses aws-kms:, so AWS_SECRET_ACCESS_KEY must be set.')
    return cachedMasterKey(awsKmsMasterKey({ keyArn: text.slice('aws-kms:'.length), accessKeyId, secretAccessKey, sessionToken: s.env.AWS_SESSION_TOKEN || undefined, fetch: s.fetch }), s.now)
  }
  if (text.startsWith('gcp-kms:')) {
    const serviceAccountJson = s.env.GCP_SERVICE_ACCOUNT_JSON
    if (!serviceAccountJson) throw new Error('GW_MASTER_KEY uses gcp-kms:, so GCP_SERVICE_ACCOUNT_JSON must be set.')
    return cachedMasterKey(gcpKmsMasterKey({ keyName: text.slice('gcp-kms:'.length), serviceAccountJson, fetch: s.fetch, now: s.now }), s.now)
  }
  return envMasterKey(text)
}
