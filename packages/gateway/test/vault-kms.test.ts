import { beforeAll, describe, expect, test } from 'vitest'
import { awsKmsMasterKey, gcpKmsMasterKey, masterKeyFromSpec } from '../src/vault-kms'
import { decryptSecret, encryptSecret, envMasterKey, newMasterKeyBase64 } from '../src/vault'
import { rotateMasterKey } from '../src/vault-rotate'
import { makeTestDb } from './helpers'

const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u))
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
const utf8 = (s: string) => new TextEncoder().encode(s)
const ctx = { id: 'row-1', provider: 'openrouter' }

// A fake KMS keeps what it was asked to encrypt, so a blob decrypts only with the same context.
function fakeKms() {
  const blobs = new Map<string, { plaintext: string; context: string }>()
  return {
    encrypt(plaintext: string, context: string) {
      const blob = b64(crypto.getRandomValues(new Uint8Array(24)))
      blobs.set(blob, { plaintext, context })
      return blob
    },
    decrypt(blob: string, context: string): string | null {
      const hit = blobs.get(blob)
      return hit && hit.context === context ? hit.plaintext : null
    },
  }
}

const ARN = 'arn:aws:kms:us-east-2:111122223333:key/1234abcd-12ab-34cd-56ef-1234567890ab'
const CREDS = { accessKeyId: 'AKIAEXAMPLE', secretAccessKey: 'example-secret-access-key' }
const jsonRes = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/x-amz-json-1.1' } })

function awsFake() {
  const kms = fakeKms()
  const seen: { url: string; headers: Headers; body: any }[] = []
  let failWith: { status: number; body: unknown } | null = null
  const fetch: typeof globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers)
    const body = JSON.parse(String(init?.body))
    seen.push({ url: String(input), headers, body })
    if (failWith) return jsonRes(failWith.body, failWith.status)
    const context = JSON.stringify(body.EncryptionContext ?? null)
    if (headers.get('x-amz-target') === 'TrentService.Encrypt') return jsonRes({ CiphertextBlob: kms.encrypt(body.Plaintext, context), KeyId: body.KeyId })
    const plaintext = kms.decrypt(body.CiphertextBlob, context)
    return plaintext === null ? jsonRes({ __type: 'InvalidCiphertextException', message: 'secret detail' }, 400) : jsonRes({ Plaintext: plaintext, KeyId: body.KeyId })
  }
  return { fetch, seen, fail: (status: number, body: unknown) => { failWith = { status, body } } }
}

describe('aws-kms', () => {
  test('wraps and unwraps a data key with Encrypt and Decrypt, signed for the key region', async () => {
    const f = awsFake()
    const mk = awsKmsMasterKey({ keyArn: ARN, ...CREDS, fetch: f.fetch })
    const dataKey = crypto.getRandomValues(new Uint8Array(32))
    const wrapped = await mk.wrap(dataKey, ctx)
    expect(wrapped.startsWith('v2:aws-kms:')).toBe(true)
    expect(Array.from(await mk.unwrap(wrapped, ctx))).toEqual(Array.from(dataKey))

    const [enc, dec] = f.seen
    expect(enc!.url).toBe('https://kms.us-east-2.amazonaws.com/')
    expect(enc!.headers.get('x-amz-target')).toBe('TrentService.Encrypt')
    expect(enc!.headers.get('content-type')).toBe('application/x-amz-json-1.1')
    expect(enc!.headers.get('authorization')).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE\/\d{8}\/us-east-2\/kms\/aws4_request/)
    expect(enc!.body).toEqual({
      KeyId: ARN, Plaintext: b64(dataKey),
      EncryptionContext: { purpose: 'ai-gateway provider key', row_id: 'row-1', provider: 'openrouter' },
    })
    expect(dec!.headers.get('x-amz-target')).toBe('TrentService.Decrypt')
    expect(dec!.body).toEqual({
      KeyId: ARN, CiphertextBlob: wrapped.slice('v2:aws-kms:'.length),
      EncryptionContext: enc!.body.EncryptionContext,
    })
  })

  test('sends the session token when there is one, and uses the China host for aws-cn', async () => {
    const f = awsFake()
    const arn = 'arn:aws-cn:kms:cn-north-1:111122223333:key/1234abcd-12ab-34cd-56ef-1234567890ab'
    await awsKmsMasterKey({ keyArn: arn, ...CREDS, sessionToken: 'tok', fetch: f.fetch }).wrap(new Uint8Array(32), ctx)
    expect(f.seen[0]!.url).toBe('https://kms.cn-north-1.amazonaws.com.cn/')
    expect(f.seen[0]!.headers.get('x-amz-security-token')).toBe('tok')
  })

  test('works through the whole vault: encryptSecret and decryptSecret', async () => {
    const mk = awsKmsMasterKey({ keyArn: ARN, ...CREDS, fetch: awsFake().fetch })
    const row = await encryptSecret(mk, 'sk-or-v1-abcdef123456', ctx)
    expect(await decryptSecret(mk, { ...row, ...ctx })).toBe('sk-or-v1-abcdef123456')
    // The row holds no plaintext key.
    expect(JSON.stringify(row)).not.toContain('abcdef')
  })

  test('KMS refuses a row moved to another id, because the encryption context differs', async () => {
    const mk = awsKmsMasterKey({ keyArn: ARN, ...CREDS, fetch: awsFake().fetch })
    const row = await encryptSecret(mk, 'sk-or-v1-abcdef123456', ctx)
    await expect(decryptSecret(mk, { ...row, id: 'row-2', provider: 'openrouter' })).rejects.toThrow(/AWS KMS Decrypt failed.*InvalidCiphertextException/)
  })

  test('an error names the status and error type, and shows nothing else from the answer', async () => {
    const f = awsFake()
    f.fail(400, { __type: 'AccessDeniedException', message: 'User: arn:aws:iam::1:user/x is not authorized' })
    const err = await awsKmsMasterKey({ keyArn: ARN, ...CREDS, fetch: f.fetch }).wrap(new Uint8Array(32), ctx).then(() => null, (e: unknown) => e as Error)
    expect(err?.message).toBe('AWS KMS Encrypt failed: HTTP 400 (AccessDeniedException).')
  })

  test('an error with a body that is not JSON still gives the status', async () => {
    const fetch = (async () => new Response('<html>nope</html>', { status: 503 })) as unknown as typeof globalThis.fetch
    const err = await awsKmsMasterKey({ keyArn: ARN, ...CREDS, fetch }).unwrap('v2:aws-kms:AAAA', ctx).then(() => null, (e: unknown) => e as Error)
    expect(err?.message).toBe('AWS KMS Decrypt failed: HTTP 503.')
  })

  test('a network failure does not carry the underlying message', async () => {
    const fetch = (async () => { throw new Error('connect ECONNREFUSED with header AKIAEXAMPLE') }) as unknown as typeof globalThis.fetch
    const err = await awsKmsMasterKey({ keyArn: ARN, ...CREDS, fetch }).wrap(new Uint8Array(32), ctx).then(() => null, (e: unknown) => e as Error)
    expect(err?.message).toBe('AWS KMS Encrypt could not be reached.')
  })

  test('an answer with a data key of the wrong size is refused', async () => {
    const fetch = (async () => jsonRes({ Plaintext: b64(new Uint8Array(16)) })) as unknown as typeof globalThis.fetch
    await expect(awsKmsMasterKey({ keyArn: ARN, ...CREDS, fetch }).unwrap('v2:aws-kms:AAAA', ctx)).rejects.toThrow(/32 bytes/)
  })

  test('needs a context, and refuses the old format', async () => {
    const mk = awsKmsMasterKey({ keyArn: ARN, ...CREDS, fetch: awsFake().fetch })
    await expect(mk.wrap(new Uint8Array(32))).rejects.toThrow(/row id and provider/)
    await expect(mk.unwrap('AAAA', ctx)).rejects.toThrow(/old format|rotate-master-key/)
  })

  test.each(['', 'alias/x', 'arn:aws:s3:::bucket', 'arn:aws:kms:us-east-2:123:key/x', 'arn:aws:kms:US_EAST:111122223333:key/x', 'arn:aws:kms:us-east-2:111122223333:key/'])('refuses the key ARN "%s"', (arn) => {
    expect(() => awsKmsMasterKey({ keyArn: arn, ...CREDS, fetch: awsFake().fetch })).toThrow(/key ARN/)
  })

  test('accepts an alias ARN', () => {
    expect(() => awsKmsMasterKey({ keyArn: 'arn:aws:kms:eu-west-1:111122223333:alias/gateway', ...CREDS, fetch: awsFake().fetch })).not.toThrow()
  })
})

// ---- Google Cloud KMS

const KEY_NAME = 'projects/my-project/locations/europe-west1/keyRings/gateway/cryptoKeys/master'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const SCOPE = 'https://www.googleapis.com/auth/cloudkms'
const b64url = (u: Uint8Array) => b64(u).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
const unb64url = (s: string) => unb64(s.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - (s.length % 4)) % 4))

let serviceAccountJson = ''
let publicKey: CryptoKey

beforeAll(async () => {
  const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify'])
  publicKey = pair.publicKey
  const der = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey))
  const pem = `-----BEGIN PRIVATE KEY-----\n${b64(der).match(/.{1,64}/g)!.join('\n')}\n-----END PRIVATE KEY-----\n`
  serviceAccountJson = JSON.stringify({ type: 'service_account', client_email: 'gateway@my-project.iam.gserviceaccount.com', private_key: pem, token_uri: TOKEN_URL })
})

function gcpFake(opts: { expiresIn?: number } = {}) {
  const kms = fakeKms()
  const log: string[] = []
  const jwts: { header: any; claims: any; signatureOk: boolean }[] = []
  const bodies: any[] = []
  let tokens = 0
  let rejectNextKms = false
  let nameOverride: string | null = null
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const headers = new Headers(init?.headers)
    log.push(url)
    if (url === TOKEN_URL) {
      expect(headers.get('content-type')).toBe('application/x-www-form-urlencoded')
      const form = new URLSearchParams(String(init?.body))
      expect(form.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer')
      const [h, c, s] = form.get('assertion')!.split('.') as [string, string, string]
      const signatureOk = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', publicKey, unb64url(s), utf8(`${h}.${c}`))
      jwts.push({ header: JSON.parse(new TextDecoder().decode(unb64url(h))), claims: JSON.parse(new TextDecoder().decode(unb64url(c))), signatureOk })
      tokens++
      return new Response(JSON.stringify({ access_token: `token-${tokens}`, expires_in: opts.expiresIn ?? 3600, token_type: 'Bearer' }))
    }
    if (rejectNextKms) { rejectNextKms = false; return new Response('{"error":{"status":"UNAUTHENTICATED"}}', { status: 401 }) }
    expect(headers.get('authorization')).toBe(`Bearer token-${tokens}`)
    const body = JSON.parse(String(init?.body))
    bodies.push(body)
    const context = body.additionalAuthenticatedData ?? ''
    if (url === `https://cloudkms.googleapis.com/v1/${KEY_NAME}:encrypt`) {
      return new Response(JSON.stringify({ name: nameOverride ?? `${KEY_NAME}/cryptoKeyVersions/1`, ciphertext: kms.encrypt(body.plaintext, context) }))
    }
    if (url === `https://cloudkms.googleapis.com/v1/${KEY_NAME}:decrypt`) {
      const plaintext = kms.decrypt(body.ciphertext, context)
      return plaintext === null ? new Response('{"error":{"message":"Decryption failed: secret detail"}}', { status: 400 }) : new Response(JSON.stringify({ plaintext }))
    }
    return new Response('not found', { status: 404 })
  }) as typeof globalThis.fetch
  return { fetch, log, jwts, bodies, tokenCalls: () => tokens, rejectNextKms: () => { rejectNextKms = true }, nameOverride: (n: string) => { nameOverride = n } }
}

describe('gcp-kms', () => {
  test('gets a token with a signed service account JWT, then wraps and unwraps', async () => {
    const f = gcpFake()
    let now = 1_700_000_000_000
    const mk = gcpKmsMasterKey({ keyName: KEY_NAME, serviceAccountJson, fetch: f.fetch, now: () => now })
    const dataKey = crypto.getRandomValues(new Uint8Array(32))
    const wrapped = await mk.wrap(dataKey, ctx)
    expect(wrapped.startsWith('v2:gcp-kms:')).toBe(true)
    expect(Array.from(await mk.unwrap(wrapped, ctx))).toEqual(Array.from(dataKey))

    const jwt = f.jwts[0]!
    expect(jwt.header).toMatchObject({ alg: 'RS256', typ: 'JWT' })
    expect(jwt.claims).toEqual({ iss: 'gateway@my-project.iam.gserviceaccount.com', scope: SCOPE, aud: TOKEN_URL, iat: 1_700_000_000, exp: 1_700_003_600 })
    expect(jwt.signatureOk).toBe(true)

    expect(f.bodies[0]).toEqual({
      plaintext: b64(dataKey),
      additionalAuthenticatedData: b64(utf8(JSON.stringify(['ai-gateway/provider-key', 'row-1', 'openrouter']))),
    })
    expect(f.bodies[1]).toMatchObject({ additionalAuthenticatedData: f.bodies[0].additionalAuthenticatedData })
  })

  test('reuses the token until a minute before it ends, then asks for a new one', async () => {
    const f = gcpFake({ expiresIn: 3600 })
    let now = 1_700_000_000_000
    const mk = gcpKmsMasterKey({ keyName: KEY_NAME, serviceAccountJson, fetch: f.fetch, now: () => now })
    await mk.wrap(new Uint8Array(32), ctx)
    await mk.wrap(new Uint8Array(32), ctx)
    expect(f.tokenCalls()).toBe(1)
    now += 3600_000 - 61_000
    await mk.wrap(new Uint8Array(32), ctx)
    expect(f.tokenCalls()).toBe(1)
    now += 2_000
    await mk.wrap(new Uint8Array(32), ctx)
    expect(f.tokenCalls()).toBe(2)
  })

  test('on a 401 it gets a new token and tries once more', async () => {
    const f = gcpFake()
    const mk = gcpKmsMasterKey({ keyName: KEY_NAME, serviceAccountJson, fetch: f.fetch, now: () => 1_700_000_000_000 })
    await mk.wrap(new Uint8Array(32), ctx)
    f.rejectNextKms()
    await mk.wrap(new Uint8Array(32), ctx)
    expect(f.tokenCalls()).toBe(2)
  })

  test('works through the whole vault, and KMS refuses a row moved to another id', async () => {
    const mk = gcpKmsMasterKey({ keyName: KEY_NAME, serviceAccountJson, fetch: gcpFake().fetch })
    const row = await encryptSecret(mk, 'sk-or-v1-abcdef123456', ctx)
    expect(await decryptSecret(mk, { ...row, ...ctx })).toBe('sk-or-v1-abcdef123456')
    const err = await decryptSecret(mk, { ...row, id: 'row-2', provider: 'openrouter' }).then(() => null, (e: unknown) => e as Error)
    expect(err?.message).toBe('Google Cloud KMS decrypt failed: HTTP 400.')
  })

  test('refuses an answer from a different key', async () => {
    const f = gcpFake()
    f.nameOverride('projects/other/locations/global/keyRings/r/cryptoKeys/k/cryptoKeyVersions/1')
    const mk = gcpKmsMasterKey({ keyName: KEY_NAME, serviceAccountJson, fetch: f.fetch })
    await expect(mk.wrap(new Uint8Array(32), ctx)).rejects.toThrow(/different key/)
  })

  test('a failed token request gives the status only', async () => {
    const fetch = (async () => new Response('{"error":"invalid_grant","error_description":"Invalid JWT Signature."}', { status: 400 })) as unknown as typeof globalThis.fetch
    const err = await gcpKmsMasterKey({ keyName: KEY_NAME, serviceAccountJson, fetch }).wrap(new Uint8Array(32), ctx).then(() => null, (e: unknown) => e as Error)
    expect(err?.message).toBe('Google sign-in for the service account failed: HTTP 400.')
  })

  test('refuses a service account JSON that is wrong, without echoing it', () => {
    const fetch = gcpFake().fetch
    for (const bad of ['', 'not json {{ secret-text', '{"client_email":"a@b.c"}', '{"private_key":"x"}', '[]']) {
      const err = (() => { try { gcpKmsMasterKey({ keyName: KEY_NAME, serviceAccountJson: bad, fetch }); return null } catch (e) { return e as Error } })()
      expect(err?.message).toMatch(/GCP_SERVICE_ACCOUNT_JSON/)
      expect(err?.message).not.toContain('secret-text')
    }
  })

  test.each(['', 'master', 'projects/p/locations/l/keyRings/r', 'projects/p/locations/l/keyRings/r/cryptoKeys/k/cryptoKeyVersions/1', 'projects/p/locations/l/keyRings/r/cryptoKeys/k?x=1', 'projects/p/locations/l/keyRings/r/cryptoKeys/k/..'])('refuses the key name "%s"', (name) => {
    expect(() => gcpKmsMasterKey({ keyName: name, serviceAccountJson, fetch: gcpFake().fetch })).toThrow(/key resource name/)
  })

  test('a bad private key gives a clear error', async () => {
    const bad = JSON.stringify({ client_email: 'a@b.c', private_key: '-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n' })
    await expect(gcpKmsMasterKey({ keyName: KEY_NAME, serviceAccountJson: bad, fetch: gcpFake().fetch }).wrap(new Uint8Array(32), ctx)).rejects.toThrow(/private key/)
  })
})

describe('masterKeyFromSpec', () => {
  test('a base64 key uses the env driver', async () => {
    const mk = await masterKeyFromSpec(b64(new Uint8Array(32).fill(7)), { env: {}, fetch: gcpFake().fetch })
    expect(mk.driver).toBe('env')
  })

  test('aws-kms: reads the standard AWS variables', async () => {
    const f = awsFake()
    const mk = await masterKeyFromSpec(`aws-kms:${ARN}`, { env: { AWS_ACCESS_KEY_ID: 'AKIAEXAMPLE', AWS_SECRET_ACCESS_KEY: 'example-secret-access-key', AWS_SESSION_TOKEN: 'tok' }, fetch: f.fetch })
    expect(mk.driver).toBe('aws-kms')
    await mk.wrap(new Uint8Array(32), ctx)
    expect(f.seen[0]!.headers.get('x-amz-security-token')).toBe('tok')
  })

  test('aws-kms: names the missing variable', async () => {
    await expect(masterKeyFromSpec(`aws-kms:${ARN}`, { env: { AWS_ACCESS_KEY_ID: 'AKIAEXAMPLE' }, fetch: awsFake().fetch })).rejects.toThrow(/AWS_SECRET_ACCESS_KEY/)
    await expect(masterKeyFromSpec(`aws-kms:${ARN}`, { env: {}, fetch: awsFake().fetch })).rejects.toThrow(/AWS_ACCESS_KEY_ID/)
  })

  test('gcp-kms: reads GCP_SERVICE_ACCOUNT_JSON, and names it when missing', async () => {
    const mk = await masterKeyFromSpec(`gcp-kms:${KEY_NAME}`, { env: { GCP_SERVICE_ACCOUNT_JSON: serviceAccountJson }, fetch: gcpFake().fetch })
    expect(mk.driver).toBe('gcp-kms')
    await expect(masterKeyFromSpec(`gcp-kms:${KEY_NAME}`, { env: {}, fetch: gcpFake().fetch })).rejects.toThrow(/GCP_SERVICE_ACCOUNT_JSON/)
  })

  test('a spec that is none of the forms gets the base64 error and is not echoed', async () => {
    const err = await masterKeyFromSpec('aws-kmz:oops-secret', { env: {}, fetch: gcpFake().fetch }).then(() => null, (e: unknown) => e as Error)
    expect(err?.message).toMatch(/GW_MASTER_KEY/)
    expect(err?.message).not.toContain('oops-secret')
  })
})

describe('rotation between drivers', () => {
  test('moves rows from the env key to aws-kms, and then to gcp-kms', async () => {
    const env = await envMasterKey(newMasterKeyBase64())
    const aws = awsKmsMasterKey({ keyArn: ARN, ...CREDS, fetch: awsFake().fetch })
    const gcp = gcpKmsMasterKey({ keyName: KEY_NAME, serviceAccountJson, fetch: gcpFake().fetch })
    const db = await makeTestDb()
    const legacy = await encryptSecret(env, 'sk-legacy-row-0001')
    const v2 = await encryptSecret(env, 'sk-version-two-0002', { id: 'b', provider: 'openai' })
    await db.insertInto('provider_keys').values([
      { id: 'a', provider: 'openrouter', label: 'a', ...legacy, status: 'active', drain_until: null, created_at: 1 },
      { id: 'b', provider: 'openai', label: 'b', ...v2, status: 'active', drain_until: null, created_at: 1 },
    ]).execute()
    const read = async (mk: typeof env, id: string) => decryptSecret(mk, await db.selectFrom('provider_keys').selectAll().where('id', '=', id).executeTakeFirstOrThrow())

    expect(await rotateMasterKey(db, env, aws)).toEqual({ rewrapped: 1, upgraded: 1, alreadyDone: 0 })
    expect(await read(aws, 'a')).toBe('sk-legacy-row-0001')
    expect(await read(aws, 'b')).toBe('sk-version-two-0002')
    await expect(read(env, 'b')).rejects.toThrow(/aws-kms/)

    expect(await rotateMasterKey(db, aws, gcp)).toEqual({ rewrapped: 2, upgraded: 0, alreadyDone: 0 })
    expect(await read(gcp, 'a')).toBe('sk-legacy-row-0001')
    expect(await read(gcp, 'b')).toBe('sk-version-two-0002')
  })
})
