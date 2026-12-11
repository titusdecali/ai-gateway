import { describe, expect, test } from 'vitest'
import { readConfig } from '../src/config'
import { pickHttpSender } from '../src/email/index'
import { postmarkSender } from '../src/email/postmark'
import { resendSender } from '../src/email/resend'
import { sesSender } from '../src/email/ses'
import { EmailError, type EmailMessage } from '../src/email/types'

const msg: EmailMessage = {
  from: 'Gateway <alerts@example.com>', to: ['a@example.com', 'b@example.com'],
  subject: 'Budget alert', text: 'plain body', html: '<p>html body</p>'
}

interface Call { url: string; init: RequestInit & { headers: Record<string, string> } }
function fakeFetch(respond: () => Response | Promise<Response>) {
  const calls: Call[] = []
  const fn = (async (url: string, init: Call['init']) => { calls.push({ url, init }); return respond() }) as unknown as typeof fetch
  return { fn, calls }
}
const ok = () => new Response('{"id":"1"}', { status: 200 })
const lower = (h: Record<string, string>) => Object.fromEntries(Object.entries(h).map(([k, v]) => [k.toLowerCase(), v]))
const sentError = async (p: Promise<void>) => p.then(() => null, (e: unknown) => e)

describe('resendSender', () => {
  test('url, headers and JSON body', async () => {
    const f = fakeFetch(ok)
    await resendSender('re_test_123', f.fn).send(msg)
    expect(f.calls).toHaveLength(1)
    const { url, init } = f.calls[0]!
    expect(url).toBe('https://api.resend.com/emails')
    expect(init.method).toBe('POST')
    const h = lower(init.headers)
    expect(h.authorization).toBe('Bearer re_test_123')
    expect(h['content-type']).toBe('application/json')
    expect(JSON.parse(init.body as string)).toEqual({
      from: msg.from, to: msg.to, subject: msg.subject, text: msg.text, html: msg.html
    })
  })
  test('has a name', () => { expect(resendSender('k', fakeFetch(ok).fn).name).toBe('resend') })
})

describe('postmarkSender', () => {
  test('url, headers and JSON body', async () => {
    const f = fakeFetch(ok)
    await postmarkSender('pm_test_123', f.fn).send(msg)
    const { url, init } = f.calls[0]!
    expect(url).toBe('https://api.postmarkapp.com/email')
    expect(init.method).toBe('POST')
    const h = lower(init.headers)
    expect(h['x-postmark-server-token']).toBe('pm_test_123')
    expect(h.accept).toBe('application/json')
    expect(h['content-type']).toBe('application/json')
    expect(JSON.parse(init.body as string)).toEqual({
      From: msg.from, To: 'a@example.com,b@example.com', Subject: msg.subject,
      TextBody: msg.text, HtmlBody: msg.html, MessageStream: 'outbound'
    })
  })
})

describe('sesSender', () => {
  const creds = { accessKeyId: 'AKIATEST123', secretAccessKey: 'secret-test-456', region: 'eu-west-1' }
  test('url, signed headers and JSON body', async () => {
    const f = fakeFetch(ok)
    await sesSender(creds, f.fn).send(msg)
    const { url, init } = f.calls[0]!
    expect(url).toBe('https://email.eu-west-1.amazonaws.com/v2/email/outbound-emails')
    expect(init.method).toBe('POST')
    const h = lower(init.headers)
    expect(h.authorization).toMatch(/^AWS4-HMAC-SHA256 /)
    expect(h.authorization).toContain('Credential=AKIATEST123/')
    expect(h.authorization).toContain('/eu-west-1/ses/aws4_request')
    expect(h['x-amz-date']).toMatch(/^\d{8}T\d{6}Z$/)
    expect(h['content-type']).toBe('application/json')
    expect(h['x-amz-security-token']).toBeUndefined()
    expect(JSON.parse(init.body as string)).toEqual({
      FromEmailAddress: msg.from,
      Destination: { ToAddresses: msg.to },
      Content: { Simple: { Subject: { Data: msg.subject }, Body: { Text: { Data: msg.text }, Html: { Data: msg.html } } } }
    })
  })
  test('no secret in the URL, and the secret key is never sent', async () => {
    const f = fakeFetch(ok)
    await sesSender({ ...creds, sessionToken: 'token-test-789' }, f.fn).send(msg)
    const { url, init } = f.calls[0]!
    expect(url).not.toContain('secret-test-456')
    expect(url).not.toContain('AKIATEST123')
    expect(url).not.toContain('token-test-789')
    expect(url).not.toContain('?')
    expect(JSON.stringify(init.headers)).not.toContain('secret-test-456')
    expect(lower(init.headers)['x-amz-security-token']).toBe('token-test-789')
  })
  test('a region that is not a plain region name is refused before any request', async () => {
    const f = fakeFetch(ok)
    const e = await sentError(sesSender({ ...creds, region: 'evil.example/x' }, f.fn).send(msg))
    expect(e).toBeInstanceOf(EmailError)
    expect(f.calls).toHaveLength(0)
  })
})

describe.each([
  ['resend', (f: typeof fetch) => resendSender('re_test_123', f)],
  ['postmark', (f: typeof fetch) => postmarkSender('pm_test_123', f)],
  ['ses', (f: typeof fetch) => sesSender({ accessKeyId: 'AKIATEST123', secretAccessKey: 'secret-test-456', region: 'us-east-1' }, f)]
])('%s failures', (_name, make) => {
  test('a 401 with a body that holds the key gives HTTP 401 and no body text', async () => {
    const f = fakeFetch(() => new Response('{"message":"bad key re_test_123 pm_test_123 secret-test-456"}', { status: 401 }))
    const e = await sentError(make(f.fn).send(msg))
    expect(e).toBeInstanceOf(EmailError)
    expect((e as EmailError).message).toBe('HTTP 401')
    expect(String((e as EmailError).stack)).not.toContain('re_test_123')
  })
  test('a 500 gives HTTP 500', async () => {
    const e = await sentError(make(fakeFetch(() => new Response('', { status: 500 })).fn).send(msg))
    expect((e as EmailError).message).toBe('HTTP 500')
  })
  test('a rejected fetch gives network error and hides the cause text', async () => {
    const f = fakeFetch(() => { throw new Error('connect failed re_test_123') })
    const e = await sentError(make(f.fn).send(msg))
    expect(e).toBeInstanceOf(EmailError)
    expect((e as EmailError).message).toBe('network error')
  })
  test('each request carries an abort signal for the timeout', async () => {
    const f = fakeFetch(ok)
    await make(f.fn).send(msg)
    expect(f.calls[0]!.init.signal).toBeInstanceOf(AbortSignal)
  })
})

describe('pickHttpSender', () => {
  const ses = { accessKeyId: 'AKIATEST123', secretAccessKey: 'secret-test-456', region: 'us-east-1' }
  const f = fakeFetch(ok).fn
  test('null when nothing is set', () => { expect(pickHttpSender({}, f)).toBeNull() })
  test('order: resend, postmark, ses', () => {
    expect(pickHttpSender({ resendApiKey: 'r', postmarkServerToken: 'p', ses }, f)?.name).toBe('resend')
    expect(pickHttpSender({ postmarkServerToken: 'p', ses }, f)?.name).toBe('postmark')
    expect(pickHttpSender({ ses }, f)?.name).toBe('ses')
  })
  test('never SMTP, and SMTP alone gives null', () => {
    expect(pickHttpSender({ smtpUrl: 'smtp://localhost:1025' }, f)).toBeNull()
  })
})

describe('readConfig email variables', () => {
  const base = { DATABASE_URL: 'sqlite:./gateway.db', GW_MASTER_KEY: 'abc' }
  const cfg = (extra: Record<string, string | undefined>) => readConfig({ ...base, ...extra })
  const message = (extra: Record<string, string | undefined>) => { const r = cfg(extra); return r.ok ? null : r.message }

  test('nothing set gives nulls and an empty email object', () => {
    expect(cfg({})).toMatchObject({ ok: true, publicUrl: null, emailFrom: null, email: {} })
  })
  test('accepts good values and strips trailing slashes from PUBLIC_URL', () => {
    const r = cfg({
      PUBLIC_URL: 'https://gw.example.com//', EMAIL_FROM: 'Gateway <alerts@example.com>',
      RESEND_API_KEY: 're_test_123', POSTMARK_SERVER_TOKEN: 'pm_test_123', SMTP_URL: 'smtp://localhost:1025',
      SES_REGION: 'eu-west-1', AWS_ACCESS_KEY_ID: 'AKIATEST123', AWS_SECRET_ACCESS_KEY: 'secret-test-456',
      AWS_SESSION_TOKEN: 'token-test-789'
    })
    expect(r).toMatchObject({
      ok: true, publicUrl: 'https://gw.example.com', emailFrom: 'Gateway <alerts@example.com>',
      email: {
        resendApiKey: 're_test_123', postmarkServerToken: 'pm_test_123', smtpUrl: 'smtp://localhost:1025',
        ses: { accessKeyId: 'AKIATEST123', secretAccessKey: 'secret-test-456', sessionToken: 'token-test-789', region: 'eu-west-1' }
      }
    })
  })
  test('keeps a path in PUBLIC_URL', () => {
    expect(cfg({ PUBLIC_URL: 'http://localhost:8787/gw/' })).toMatchObject({ publicUrl: 'http://localhost:8787/gw' })
  })
  test.each(['gw.example.com', 'ftp://gw.example.com', 'javascript:alert(1)', 'https://', 'http://a b'])('rejects PUBLIC_URL %j', (u) => {
    expect(message({ PUBLIC_URL: u })).toContain('PUBLIC_URL')
  })
  test.each(['alerts@example.com', 'Gateway <alerts@example.com>', 'My Gateway <a.b+c@mail.example.com>'])('accepts EMAIL_FROM %j', (v) => {
    expect(cfg({ EMAIL_FROM: v })).toMatchObject({ ok: true, emailFrom: v })
  })
  test.each(['alerts', '<alerts@example.com', 'a@b@c', 'Name <x>', 'a@example.com\r\nBcc: z@example.com', 'a@example.com, b@example.com'])('rejects EMAIL_FROM %j', (v) => {
    expect(message({ EMAIL_FROM: v })).toContain('EMAIL_FROM')
  })
  test('SES_REGION needs both AWS keys', () => {
    expect(message({ SES_REGION: 'us-east-1' })).toContain('AWS_ACCESS_KEY_ID')
    expect(message({ SES_REGION: 'us-east-1', AWS_ACCESS_KEY_ID: 'AKIATEST123' })).toContain('AWS_SECRET_ACCESS_KEY')
  })
  test('AWS keys without SES_REGION are ignored', () => {
    expect(cfg({ AWS_ACCESS_KEY_ID: 'AKIATEST123', AWS_SECRET_ACCESS_KEY: 'secret-test-456' })).toMatchObject({ ok: true, email: {} })
  })
  test('SES_REGION must be a plain region name', () => {
    expect(message({ SES_REGION: 'a/b', AWS_ACCESS_KEY_ID: 'k', AWS_SECRET_ACCESS_KEY: 's' })).toContain('SES_REGION')
  })
  test('SMTP_URL must be smtp:// or smtps://, and the message never prints it', () => {
    const m = message({ SMTP_URL: 'http://user:hunter2@host' })!
    expect(m).toContain('SMTP_URL')
    expect(m).not.toContain('hunter2')
    expect(cfg({ SMTP_URL: 'smtps://user:pw@host:465' }).ok).toBe(true)
  })
  test('empty strings count as unset', () => {
    expect(cfg({ RESEND_API_KEY: '', PUBLIC_URL: '', EMAIL_FROM: '' })).toMatchObject({ ok: true, publicUrl: null, emailFrom: null, email: {} })
  })
})

test('Cloudflare sender: named From, and a binding error becomes a safe EmailError', async () => {
  const { cloudflareSender, parseFrom } = await import('../src/email/cloudflare')
  expect(parseFrom('AI Gateway <noreply@example.com>')).toEqual({ name: 'AI Gateway', email: 'noreply@example.com' })
  expect(parseFrom('noreply@example.com')).toBe('noreply@example.com')
  expect(parseFrom('<noreply@example.com>')).toBe('noreply@example.com')
  const failing = cloudflareSender({ send: async () => { throw Object.assign(new Error('secret detail'), { code: 'E_SENDER_DOMAIN_NOT_CONFIGURED' }) } })
  await expect(failing.send({ from: 'a@example.com', to: ['b@example.com'], subject: 's', text: 't', html: 'h' })).rejects.toThrow('Cloudflare: E_SENDER_DOMAIN_NOT_CONFIGURED')
})
