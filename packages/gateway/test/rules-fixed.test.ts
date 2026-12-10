import { expect, test } from 'vitest'
import type { RuleRow } from '../src/db/types'
import { checkFixed, PATTERN_SCAN_CHARS, type RuleInput } from '../src/rules/fixed'
import type { RuleKind } from '../src/rules/types'

const rule = (kind: RuleKind, settings: unknown): RuleRow => ({
  id: 'r1', name: 'r', enabled: 1, position: 1, scope_namespace: null, kind,
  settings: typeof settings === 'string' ? settings : JSON.stringify(settings), action: 'block', created_at: 1,
})
const input = (over: Partial<RuleInput> = {}): RuleInput => ({
  text: 'Summarize this invoice.', purpose: 'Summarize one invoice', maxOutputTokens: 500, model: 'openrouter/a', ...over,
})

test.each<[string, RuleRow, RuleInput, boolean]>([
  ['allow_models: model in the list', rule('allow_models', { models: ['openrouter/a', 'openrouter/b'] }), input(), false],
  ['allow_models: model not in the list', rule('allow_models', { models: ['openrouter/b'] }), input(), true],
  ['deny_models: model in the list', rule('deny_models', { models: ['openrouter/a'] }), input(), true],
  ['deny_models: model not in the list', rule('deny_models', { models: ['openrouter/b'] }), input(), false],
  ['max_input_tokens: under', rule('max_input_tokens', { limit: 10 }), input({ text: 'x'.repeat(40) }), false],
  ['max_input_tokens: over', rule('max_input_tokens', { limit: 10 }), input({ text: 'x'.repeat(41) }), true],
  ['max_output_tokens: at the limit', rule('max_output_tokens', { limit: 500 }), input(), false],
  ['max_output_tokens: over', rule('max_output_tokens', { limit: 499 }), input(), true],
  ['max_output_tokens: no limit asked for', rule('max_output_tokens', { limit: 1 }), input({ maxOutputTokens: null }), false],
  ['deny_pattern: match', rule('deny_pattern', { pattern: 'invoice', flags: '' }), input(), true],
  ['deny_pattern: no match', rule('deny_pattern', { pattern: 'contract', flags: '' }), input(), false],
  ['deny_pattern: case matters without the i flag', rule('deny_pattern', { pattern: 'INVOICE', flags: '' }), input(), false],
  ['deny_pattern: the i flag', rule('deny_pattern', { pattern: 'INVOICE', flags: 'i' }), input(), true],
  ['detect_card: a card number', rule('detect_card', {}), input({ text: 'card 4242 4242 4242 4242' }), true],
  ['detect_card: none', rule('detect_card', {}), input(), false],
  ['detect_api_key: a key', rule('detect_api_key', {}), input({ text: `key sk-${'a'.repeat(30)}` }), true],
  ['detect_api_key: none', rule('detect_api_key', {}), input(), false],
  ['require_purpose: purpose given', rule('require_purpose', {}), input(), false],
  ['require_purpose: no purpose', rule('require_purpose', {}), input({ purpose: null }), true],
  ['require_purpose: blank purpose', rule('require_purpose', {}), input({ purpose: '   ' }), true],
  ['judged rules are never matched here', rule('judged', { rule: 'No legal advice.' }), input(), false],
])('%s', (_name, r, i, expected) => {
  expect(checkFixed(r, i)).toBe(expected)
})

test('deny_pattern scans the first and the last PATTERN_SCAN_CHARS characters', () => {
  const r = rule('deny_pattern', { pattern: 'needle', flags: '' })
  expect(checkFixed(r, input({ text: 'x'.repeat(PATTERN_SCAN_CHARS - 6) + 'needle' }))).toBe(true)
  // Text at the end of a long prompt is found too.
  expect(checkFixed(r, input({ text: 'x'.repeat(PATTERN_SCAN_CHARS) + 'needle' }))).toBe(true)
  expect(checkFixed(r, input({ text: 'needle' + 'x'.repeat(3 * PATTERN_SCAN_CHARS) }))).toBe(true)
  // Only the middle of a prompt over twice the scan size is not checked.
  expect(checkFixed(r, input({ text: 'x'.repeat(PATTERN_SCAN_CHARS) + 'needle' + 'x'.repeat(PATTERN_SCAN_CHARS) }))).toBe(false)
})

test.each<[string, RuleRow]>([
  ['settings that are not JSON', rule('deny_pattern', '{broken')],
  ['a pattern that does not compile', rule('deny_pattern', { pattern: '(', flags: '' })],
  ['a pattern with a bad flag', rule('deny_pattern', { pattern: 'a', flags: 'z' })],
  ['a model list that is not a list', rule('deny_models', { models: 'openrouter/a' })],
  ['a limit that is not a number', rule('max_input_tokens', { limit: 'ten' })],
  ['settings that are null', rule('allow_models', 'null')],
  ['an unknown kind', { ...rule('detect_card', {}), kind: 'nope' as never }],
])('bad stored data does not match and does not throw: %s', (_name, r) => {
  expect(checkFixed(r, input({ text: 'a ( invoice' }))).toBe(false)
})

test('same deny_pattern rule run twice on different texts gives the right answer both times', () => {
  const r = rule('deny_pattern', { pattern: 'invoice', flags: '' })
  expect(checkFixed(r, input({ text: 'Summarize this invoice.' }))).toBe(true)
  expect(checkFixed(r, input({ text: 'No issues here.' }))).toBe(false)
})

test('pattern with the g flag matches on the second call too', () => {
  const r = rule('deny_pattern', { pattern: 'invoice', flags: 'g' })
  expect(checkFixed(r, input({ text: 'invoice invoice invoice' }))).toBe(true)
  expect(checkFixed(r, input({ text: 'No issues here.' }))).toBe(false)
})
