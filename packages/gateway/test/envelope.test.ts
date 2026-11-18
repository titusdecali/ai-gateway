import { describe, expect, test } from 'vitest'
import { GatewayError } from '../src/errors'
import { parseNative, parseOpenAI } from '../src/envelope'

const ok = {
  envelope_version: '1', namespace: 'billing.invoice-summary', tier: 'fast-cheap', model: null,
  request_id: 'r-1', purpose: 'Summarize one invoice',
  input: { messages: [{ role: 'user', content: 'hi' }], max_output_tokens: 800 },
  metadata: { customer_id: 'c_123' },
}
const code = (fn: () => unknown) => { try { fn() } catch (e) { return (e as GatewayError).code } return 'no error' }

describe('parseNative', () => {
  test('accepts the brief example', () => {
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
    try { parseNative({}) } catch (e) {
      const g = e as GatewayError
      expect(g.fix.length).toBeGreaterThan(0)
      expect(g.status).toBe(400)
    }
  })
})

describe('parseOpenAI', () => {
  const body = { model: 'openrouter/anthropic/claude-haiku-5.5', messages: [{ role: 'user', content: 'hi' }], max_tokens: 50, stream: true, top_p: 0.9 }
  const h = (m: Record<string, string>) => (n: string) => m[n.toLowerCase()]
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
  test('missing request id header', () => { expect(code(() => parseOpenAI(body, h({ 'x-gw-namespace': 'billing.x' })))).toBe('envelope_invalid') })
  test('unknown tier header', () => { expect(code(() => parseOpenAI(body, h({ 'x-gw-namespace': 'billing.x', 'x-gw-request-id': 'r', 'x-gw-tier': 'zzz' })))).toBe('tier_unknown') })
})
