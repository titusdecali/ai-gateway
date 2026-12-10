import { describe, expect, test } from 'vitest'
import { findApiKey, findCardNumber } from '../src/rules/detect'

// Card numbers below are the public test numbers payment providers publish. They are not real cards.
describe('findCardNumber', () => {
  test.each([
    ['Visa test number', '4242424242424242'],
    ['with spaces', 'pay with 4242 4242 4242 4242 please'],
    ['with dashes', 'card: 4242-4242-4242-4242.'],
    ['Mastercard test number', '5555555555554444'],
    ['Amex test number, 15 digits', '378282246310005'],
    ['Amex grouped 4-6-5', '3782 822463 10005'],
    ['13 digits that pass the check', '4222222222222'],
    ['inside a sentence with other numbers', 'Order 12345, card 5555 5555 5555 4444, total 99'],
  ])('%s is found', (_name, text) => {
    expect(findCardNumber(text)).toBe(true)
  })

  test.each([
    ['one digit changed', '4242424242424241'],
    ['12 digits', '424242424242'],
    ['20 digits', '42424242424242424242'],
    ['an order number that fails the check', 'Order 1234567890123456 shipped'],
    ['a phone number', '+1 (415) 555-0132'],
    ['a date and time', '2026-11-18 22:13:20'],
    ['all zeros', '0000000000000000'],
    ['no digits', 'hello world'],
    ['empty', ''],
    ['1 million digits is fast and not a card', '1'.repeat(1_000_000)],
  ])('%s is not found', (_name, text) => {
    expect(findCardNumber(text)).toBe(false)
  })

  test('a card number at the start of a longer digit run is not found', () => {
    // 16 valid digits followed by more digits is one long number, not a card.
    expect(findCardNumber('42424242424242421234')).toBe(false)
  })
})

// Key-shaped strings below are made up. They have the right shape and nothing else.
const A = (n: number) => 'a'.repeat(n)
describe('findApiKey', () => {
  test.each([
    ['OpenAI-style key', `sk-${A(24)}`],
    ['Anthropic-style key', `sk-ant-api03-${A(30)}`],
    ['OpenRouter-style key', `sk-or-v1-${A(40)}`],
    ['project key', `sk-proj-${A(30)}`],
    ['AWS access key id', 'AKIAABCDEFGHIJKLMNOP'],
    ['GitHub token', `ghp_${A(36)}`],
    ['GitHub fine-grained token', `github_pat_${A(40)}`],
    ['Slack token', `xoxb-123456789012-${A(24)}`],
    ['Google API key', `AIza${A(35)}`],
    ['gateway token', `gw_${A(43)}`],
    ['PEM private key header', '-----BEGIN RSA PRIVATE KEY-----'],
    ['PEM private key header, no algorithm', '-----BEGIN PRIVATE KEY-----'],
    ['a key inside a sentence', `use the key sk-${A(30)} for this`],
  ])('%s is found', (_name, text) => {
    expect(findApiKey(text)).toBe(true)
  })

  test.each([
    ['a short sk- string', 'sk-short'],
    ['a word with dashes', 'task-list-of-twenty-characters'],
    ['a UUID', '3f2b8c1e-9d4a-4f6b-8e2c-1a7d5b9c0e3f'],
    ['a git commit hash', '9fceb02d0ae598e95dc970b74767f19372d61af8'],
    ['a public key header', '-----BEGIN PUBLIC KEY-----'],
    ['the word AKIA alone', 'AKIA'],
    ['a short gw_ string', 'gw_test'],
    ['plain text', 'Summarize this invoice for the customer.'],
    ['empty', ''],
  ])('%s is not found', (_name, text) => {
    expect(findApiKey(text)).toBe(false)
  })
})

test('both detectors finish fast on long input', () => {
  for (const text of ['7'.repeat(200_000), 'a'.repeat(200_000), 'sk-'.repeat(60_000), '4242 '.repeat(40_000)]) {
    const start = performance.now()
    findCardNumber(text)
    findApiKey(text)
    expect(performance.now() - start).toBeLessThan(500)
  }
})
