import { describe, expect, test } from 'vitest'
import { GatewayError } from '../src/errors'
import { openAIDefaults, parseNative, parseOpenAI } from '../src/envelope'

const ok = {
  envelope_version: '1', namespace: 'billing.invoice-summary', tier: 'fast-cheap', model: null,
  request_id: 'r-1', purpose: 'Summarize one invoice',
  input: { messages: [{ role: 'user', content: 'hi' }], max_output_tokens: 800 },
  metadata: { customer_id: 'c_123' },
}
const code = (fn: () => unknown) => { try { fn() } catch (e) { return (e as GatewayError).code } return 'no error' }

describe('parseNative', () => {
  test('accepts the example call', () => {
    const r = parseNative(ok)
    expect(r).toMatchObject({ namespace: 'billing.invoice-summary', tier: 'fast-cheap', model: null, requestId: 'r-1', maxOutputTokens: 800, stream: false, metadata: { customer_id: 'c_123' } })
  })
  test.each([
    ['not an object', 'nope', 'envelope_invalid'],
    ['undefined body', undefined, 'envelope_invalid'],
    ['wrong version', { ...ok, envelope_version: '2' }, 'envelope_invalid'],
    ['no namespace', { ...ok, namespace: undefined }, 'namespace_missing'],
    ['empty namespace', { ...ok, namespace: '' }, 'namespace_missing'],
    ['bad namespace chars', { ...ok, namespace: 'Billing.X' }, 'envelope_invalid'],
    ['namespace 6 parts', { ...ok, namespace: 'a.b.c.d.e.f' }, 'envelope_invalid'],
    ['tier and model', { ...ok, model: 'openrouter/x' }, 'tier_and_model_both_set'],
    ['neither tier nor model', { ...ok, tier: null }, 'envelope_invalid'],
    ['unknown tier', { ...ok, tier: 'fastest' }, 'tier_unknown'],
    ['no request_id', { ...ok, request_id: undefined }, 'envelope_invalid'],
    ['no messages', { ...ok, input: { messages: [] } }, 'envelope_invalid'],
    ['metadata over 2 KB', { ...ok, metadata: { a: 'x'.repeat(2100) } }, 'envelope_invalid'],
  ])('%s -> %s', (_n, body, expected) => { expect(code(() => parseNative(body))).toBe(expected) })
  test('every error has a fix hint and a status', () => {
    let caught: unknown
    try { parseNative({}) } catch (e) { caught = e }
    expect(caught).toBeInstanceOf(GatewayError)
    const g = caught as GatewayError
    expect(g.name).toBe('GatewayError')
    expect(g.fix.length).toBeGreaterThan(0)
    expect(g.status).toBe(400)
  })
  test.each([
    ['unknown top-level key', { ...ok, extra: 1 }],
    ['unknown input key', { ...ok, input: { ...ok.input, extra: 1 } }],
    ['message without content key', { ...ok, input: { messages: [{ role: 'user' }] } }],
  ])('%s -> envelope_invalid', (_n, body) => { expect(code(() => parseNative(body))).toBe('envelope_invalid') })
  const fixOf = (fn: () => unknown) => { try { fn() } catch (e) { return e as GatewayError } return undefined }
  test.each([
    ['stream', 'input.stream'],
    ['temperature', 'input.temperature'],
    ['max_output_tokens', 'input.max_output_tokens'],
    ['max_tokens', 'input.max_output_tokens'],
    ['messages', 'input.messages'],
  ])('misplaced top-level %s tells the caller to use %s', (key, path) => {
    const g = fixOf(() => parseNative({ ...ok, [key]: 1 }))
    expect(g).toBeInstanceOf(GatewayError)
    expect(g!.code).toBe('envelope_invalid')
    expect(g!.fix).toContain(path)
  })
  test('other unknown top-level key keeps the allowed-fields fix', () => {
    const g = fixOf(() => parseNative({ ...ok, extra: 1 }))
    expect(g!.code).toBe('envelope_invalid')
    expect(g!.fix).toContain('Allowed fields:')
  })
  test('content null and array content are accepted', () => {
    expect(parseNative({ ...ok, input: { messages: [{ role: 'assistant', content: null }] } }).messages).toHaveLength(1)
    expect(parseNative({ ...ok, input: { messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] } }).messages).toHaveLength(1)
  })
  test('temperature and stream stay allowed inside input', () => {
    const r = parseNative({ ...ok, input: { ...ok.input, temperature: 0.2, stream: true } })
    expect(r).toMatchObject({ temperature: 0.2, stream: true })
  })
  test('request_id over 200 characters is rejected', () => {
    expect(code(() => parseNative({ ...ok, request_id: 'x'.repeat(201) }))).toBe('envelope_invalid')
  })
})

describe('parseOpenAI', () => {
  const body = { model: 'openrouter/anthropic/claude-haiku-5.5', messages: [{ role: 'user', content: 'hi' }], max_tokens: 50, stream: true, top_p: 0.9 }
  const h = (m: Record<string, string>) => (n: string) => m[n.toLowerCase()]
  test('takes a model choice name in the model field as the tier', () => {
    const r = parseOpenAI({ model: 'fast-smart', messages: [{ role: 'user', content: 'hi' }] }, h({}), { namespace: 'bakery.orders' })
    expect(r).toMatchObject({ tier: 'fast-smart', model: null, namespace: 'bakery.orders' })
  })
  test('tier header wins over the model field', () => {
    const r = parseOpenAI(body, h({ 'x-gw-namespace': 'billing.x', 'x-gw-tier': 'smartest', 'x-gw-request-id': 'r-2', 'x-gw-purpose': 'p' }))
    expect(r).toMatchObject({ tier: 'smartest', model: null, namespace: 'billing.x', requestId: 'r-2', purpose: 'p', stream: true, maxOutputTokens: 50 })
    expect(r.passthrough).toEqual({ top_p: 0.9 })
  })
  test('no tier header pins the model field', () => {
    const r = parseOpenAI(body, h({ 'x-gw-namespace': 'billing.x', 'x-gw-request-id': 'r-2' }))
    expect(r).toMatchObject({ tier: null, model: 'openrouter/anthropic/claude-haiku-5.5' })
  })
  test('missing namespace header', () => { expect(code(() => parseOpenAI(body, h({ 'x-gw-request-id': 'r' })))).toBe('namespace_missing') })
  test('no request id header auto-generates', () => {
    const r = parseOpenAI(body, h({ 'x-gw-namespace': 'billing.x' }))
    expect(r.requestId).toMatch(/^auto-/)
  })
  test('unknown tier header', () => { expect(code(() => parseOpenAI(body, h({ 'x-gw-namespace': 'billing.x', 'x-gw-request-id': 'r', 'x-gw-tier': 'zzz' })))).toBe('tier_unknown') })
  test('missing message content key is rejected', () => {
    const b = { ...body, messages: [{ role: 'user' }] }
    expect(code(() => parseOpenAI(b, h({ 'x-gw-namespace': 'billing.x', 'x-gw-request-id': 'r', 'x-gw-tier': 'free' })))).toBe('envelope_invalid')
  })
  test('null and array content are accepted', () => {
    const hh = h({ 'x-gw-namespace': 'billing.x', 'x-gw-request-id': 'r', 'x-gw-tier': 'free' })
    expect(parseOpenAI({ ...body, messages: [{ role: 'assistant', content: null }] }, hh).messages).toHaveLength(1)
    expect(parseOpenAI({ ...body, messages: [{ role: 'user', content: [{ type: 'text', text: 'x' }] }] }, hh).messages).toHaveLength(1)
  })
  test('passthrough is an allow-list', () => {
    const raw = JSON.parse('{"model":"m","messages":[{"role":"user","content":"hi"}],"top_p":0.5,"tools":[],"models":["a"],"provider":{"order":["x"]},"route":"fallback","transforms":["t"],"plugins":[1],"unknown_field":1,"__proto__":{"polluted":true}}')
    const r = parseOpenAI(raw, h({ 'x-gw-namespace': 'billing.x', 'x-gw-request-id': 'r' }))
    expect(r.passthrough).toEqual({ top_p: 0.5, tools: [] })
    expect(Object.keys(r.passthrough)).not.toContain('__proto__')
    expect(Object.getPrototypeOf(r.passthrough)).toBe(Object.prototype)
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })
  test('empty purpose header gives null', () => {
    const r = parseOpenAI(body, h({ 'x-gw-namespace': 'billing.x', 'x-gw-request-id': 'r', 'x-gw-purpose': '' }))
    expect(r.purpose).toBeNull()
  })
})

describe('parseOpenAI with defaults (openAIDefaults)', () => {
  const oaBody = { model: 'gpt-4o-mini', messages: [{ role: 'user', content: 'hi' }], max_tokens: 50 }
  const emptyHeader = (_n: string) => undefined

  test('no headers and defaults with namespace gives that namespace and auto request id', () => {
    const r = parseOpenAI(oaBody, emptyHeader, { namespace: 'bakery.orders' })
    expect(r.namespace).toBe('bakery.orders')
    expect(r.requestId).toMatch(/^auto-/)
  })

  test('no headers and no defaults still throws namespace_missing', () => {
    const code = () => { try { parseOpenAI(oaBody, emptyHeader) } catch (e) { return (e as GatewayError).code } }
    expect(code()).toBe('namespace_missing')
  })

  test('defaults tier overrides body.model when no tier header', () => {
    const r = parseOpenAI({ ...oaBody, model: 'gpt-4o-mini' }, emptyHeader, { namespace: 'a', tier: 'cheapest' })
    expect(r.tier).toBe('cheapest')
    expect(r.model).toBeNull()
  })

  test('header request id absent or empty uses auto id', () => {
    const r1 = parseOpenAI(oaBody, (_n: string) => undefined as any, { namespace: 'a' })
    expect(r1.requestId).toMatch(/^auto-/)
    const r2 = parseOpenAI(oaBody, (n: string) => (n === 'X-GW-Request-Id' ? '' : undefined) as any, { namespace: 'a' })
    expect(r2.requestId).toMatch(/^auto-/)
  })

  test('present request id header keeps checkRequestId', () => {
    const r = parseOpenAI(oaBody, (n: string) => (n === 'X-GW-Request-Id' ? 'valid-id!' : undefined) as any, { namespace: 'a' })
    expect(r.requestId).toBe('valid-id!')
  })

  test('present tier header overrides defaults.tier', () => {
    const r = parseOpenAI(oaBody, (n: string) => ({ 'x-gw-tier': 'smartest' }[n.toLowerCase()] ?? undefined) as any, { namespace: 'a', tier: 'cheapest' })
    expect(r.tier).toBe('smartest')
  })
})

describe('openAIDefaults', () => {
  const t = (ns: string[], tiers?: string[] | null, models?: string[] | null) => openAIDefaults({
    allowedNamespaces: ns, allowedTiers: tiers ?? null, allowedModels: models ?? null,
  })

  test('one app without * gives the namespace', () => {
    expect(t(['billing.orders'])).toEqual({ namespace: 'billing.orders' })
  })

  test("['*'] gives none", () => {
    expect(t(['*'])).toEqual({})
  })

  test("['billing.*'] gives none", () => {
    expect(t(['billing.*'])).toEqual({})
  })

  test('one tier with allowedModels null gives the tier', () => {
    expect(t(['*'], ['cheapest'], null)).toEqual({ tier: 'cheapest' })
  })

  test('two tiers give none', () => {
    expect(t(['*'], ['cheap', 'cheapest'], null)).toEqual({})
  })

  test('one tier with allowedModels set gives none', () => {
    expect(t(['*'], ['cheapest'], ['gpt-4o'])).toEqual({})
  })
})

describe('purpose and request_id checks', () => {
  const hdr = (extra: Record<string, string>) => (n: string) => ({ 'x-gw-namespace': 'billing.x', 'x-gw-tier': 'free', 'x-gw-request-id': 'r', ...extra })[n.toLowerCase()]
  const oaBody = { model: 'm', messages: [{ role: 'user', content: 'hi' }] }
  const fixOf = (fn: () => unknown) => { try { fn() } catch (e) { return e as GatewayError } return undefined }

  test('purpose with a NUL is rejected on both parsers, with a fix hint', () => {
    const a = fixOf(() => parseNative({ ...ok, purpose: 'a\u0000b' }))
    expect(a!.code).toBe('envelope_invalid')
    expect(a!.fix).toContain('control characters')
    expect(code(() => parseOpenAI(oaBody, hdr({ 'x-gw-purpose': 'a\u0000b' })))).toBe('envelope_invalid')
  })
  test('purpose with DEL or another control character is rejected', () => {
    expect(code(() => parseNative({ ...ok, purpose: 'a\u007fb' }))).toBe('envelope_invalid')
    expect(code(() => parseNative({ ...ok, purpose: 'a\u001bb' }))).toBe('envelope_invalid')
  })
  test('purpose of 501 characters is rejected, 500 passes, on both parsers', () => {
    expect(code(() => parseNative({ ...ok, purpose: 'x'.repeat(501) }))).toBe('envelope_invalid')
    expect(parseNative({ ...ok, purpose: 'x'.repeat(500) }).purpose).toHaveLength(500)
    expect(code(() => parseOpenAI(oaBody, hdr({ 'x-gw-purpose': 'x'.repeat(501) })))).toBe('envelope_invalid')
    expect(parseOpenAI(oaBody, hdr({ 'x-gw-purpose': 'x'.repeat(500) })).purpose).toHaveLength(500)
  })
  test('purpose with tab, newline and carriage return passes', () => {
    expect(parseNative({ ...ok, purpose: 'line one\nline\ttwo\r\n' }).purpose).toBe('line one\nline\ttwo\r\n')
  })
  test('request_id with a space, a NUL, or a non-ASCII letter is rejected on both parsers', () => {
    for (const id of ['a b', 'a\u0000b', 'café']) {
      const g = fixOf(() => parseNative({ ...ok, request_id: id }))
      expect(g!.code).toBe('envelope_invalid')
      expect(g!.fix).toContain('printable ASCII')
      expect(code(() => parseOpenAI(oaBody, hdr({ 'x-gw-request-id': id })))).toBe('envelope_invalid')
    }
  })
  test('a UUID request_id passes', () => {
    const id = crypto.randomUUID()
    expect(parseNative({ ...ok, request_id: id }).requestId).toBe(id)
    expect(parseOpenAI(oaBody, hdr({ 'x-gw-request-id': id })).requestId).toBe(id)
  })
})
