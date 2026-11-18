import { afterEach, describe, expect, it, vi } from 'vitest'
import { emptyRuleForm, formFromRule, missingFields, movePosition, reorder, ruleBody, sendMove, type RuleForm, type RuleKind } from '../src/rule-form'

const form = (kind: RuleKind, extra: Partial<RuleForm> = {}): RuleForm => ({ ...emptyRuleForm(kind), name: 'Rule', ...extra })

describe('ruleBody', () => {
  it.each([
    ['allow_models', { models: ['openai/gpt-5-mini', 'google/gemini-3-flash'] }, { models: ['openai/gpt-5-mini', 'google/gemini-3-flash'] }],
    ['deny_models', { models: ['openai/gpt-5'] }, { models: ['openai/gpt-5'] }],
    ['max_input_tokens', { limit: '8,000' }, { limit: 8000 }],
    ['max_output_tokens', { limit: '2048' }, { limit: 2048 }],
    ['deny_pattern', { pattern: 'password\\s*[:=]', flags: 'im' }, { pattern: 'password\\s*[:=]', flags: 'im' }],
    ['detect_card', {}, {}],
    ['detect_api_key', {}, {}],
    ['require_purpose', {}, {}],
    ['judged', { ruleText: 'The prompt asks for medical advice about a named patient.' }, { rule: 'The prompt asks for medical advice about a named patient.' }],
  ] as const)('sends only the %s settings', (kind, extra, settings) => {
    // Values typed under another kind stay in the form but never reach the body.
    const f = form(kind, { ...extra, models: 'models' in extra ? [...extra.models] : ['left/over'], pattern: 'pattern' in extra ? extra.pattern : 'left over' })
    expect(ruleBody(f)).toEqual({ name: 'Rule', enabled: true, scopeNamespace: null, kind, settings, action: kind === 'judged' ? 'flag' : 'block' })
  })

  it('trims the name and sends a namespace scope', () => {
    expect(ruleBody(form('detect_card', { name: '  Cards  ', scopeNamespace: ' billing ' }))).toMatchObject({ name: 'Cards', scopeNamespace: 'billing' })
  })

  it('starts a judged rule with flag and other kinds with block', () => {
    expect(emptyRuleForm('judged').action).toBe('flag')
    expect(emptyRuleForm('detect_card').action).toBe('block')
  })

  it('reads an existing rule back into the form', () => {
    const f = formFromRule({ id: 'r1', name: 'Keys', enabled: false, position: 2, scopeNamespace: 'support', kind: 'deny_pattern', settings: { pattern: 'sk-', flags: '' }, action: 'flag' })
    expect(ruleBody(f)).toEqual({ name: 'Keys', enabled: false, scopeNamespace: 'support', kind: 'deny_pattern', settings: { pattern: 'sk-', flags: '' }, action: 'flag' })
  })

  it('names the missing fields', () => {
    expect(missingFields({ ...emptyRuleForm('allow_models') })).toEqual(['a name', 'at least one model'])
    expect(missingFields(form('judged'))).toEqual(['the rule text'])
  })
})

describe('reorder', () => {
  const ids = ['a', 'b', 'c', 'd']

  it('works out the position to send', () => {
    expect(movePosition(ids, 'c', -1)).toBe(2)
    expect(movePosition(ids, 'a', 1)).toBe(2)
    expect(movePosition(ids, 'a', -1)).toBeNull()
    expect(movePosition(ids, 'd', 1)).toBeNull()
    expect(movePosition(ids, 'b', 2)).toBe(4)
  })

  it('reorders the list the way the gateway renumbers', () => {
    const rows = ids.map((id) => ({ id }))
    expect(reorder(rows, 'c', 1).map((r) => r.id)).toEqual(['c', 'a', 'b', 'd'])
    expect(reorder(rows, 'a', 4).map((r) => r.id)).toEqual(['b', 'c', 'd', 'a'])
  })

  afterEach(() => vi.unstubAllGlobals())

  it('calls move with the right position', async () => {
    const fetchMock = vi.fn(async () => new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    expect(await sendMove(ids, 'c', -1)).toBe(2)
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/admin/api/rules/c/move')
    expect(init.method).toBe('POST')
    expect(init.body).toBe('{"position":2}')
    expect(await sendMove(ids, 'a', -1)).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
