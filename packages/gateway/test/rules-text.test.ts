import { expect, test } from 'vitest'
import { CHARS_PER_TOKEN, estimateTokens, lastMessagesThatFit, promptText } from '../src/rules/text'

test('promptText joins string content and text parts, and ignores other parts and null content', () => {
  expect(promptText([
    { role: 'system', content: 'Be brief.' },
    { role: 'user', content: [{ type: 'text', text: 'Look at this' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }, { type: 'text', text: 'and this' }] },
    { role: 'assistant', content: null },
    { role: 'user', content: 'Thanks' },
    { role: 'tool', content: 42 },
  ])).toBe('Be brief.\nLook at this\nand this\nThanks')
  expect(promptText([])).toBe('')
})

test('estimateTokens is characters divided by 4, rounded up', () => {
  expect(CHARS_PER_TOKEN).toBe(4)
  expect(estimateTokens('')).toBe(0)
  expect(estimateTokens('abcd')).toBe(1)
  expect(estimateTokens('abcde')).toBe(2)
  expect(estimateTokens('x'.repeat(4000))).toBe(1000)
})

const m = (role: string, n: number) => ({ role, content: role[0]!.repeat(n) })

test('lastMessagesThatFit keeps everything that fits', () => {
  const all = [m('system', 10), m('user', 10), m('assistant', 10), m('user', 10)]
  expect(lastMessagesThatFit(all, 40)).toEqual({ messages: all, truncated: false })
})

test('lastMessagesThatFit drops the oldest messages first and keeps system and last', () => {
  const all = [m('system', 10), m('user', 30), m('assistant', 20), m('user', 15), m('user', 10)]
  const { messages, truncated } = lastMessagesThatFit(all, 50)
  expect(truncated).toBe(true)
  // system (10) + last (10) are kept. Then the next newest that fit: user 15. assistant 20 does not fit.
  expect(messages).toEqual([all[0], all[3], all[4]])
})

test('lastMessagesThatFit never drops the last message or a system message, even when they are too long', () => {
  const all = [m('system', 100), m('user', 5), m('user', 500)]
  const { messages, truncated } = lastMessagesThatFit(all, 50)
  expect(messages).toHaveLength(2)
  expect((messages[0]!.content as string)).toBe(all[0]!.content) // system kept whole
  expect((messages[1]!.content as string)).toBe('') // last message truncated to empty (no budget left)
  expect(truncated).toBe(true)
})

test('lastMessagesThatFit stops at the first message that does not fit, so no gap is left in the middle', () => {
  const all = [m('user', 5), m('assistant', 100), m('user', 5), m('user', 5)]
  // The 100-character message does not fit, so the older 5-character message is dropped too.
  expect(lastMessagesThatFit(all, 20).messages).toEqual([all[2], all[3]])
})

test('lastMessagesThatFit truncates a very long last message to maxChars, ending with original tail', () => {
  const head = 'H'.repeat(9900)
  const tail = 'T'.repeat(100)
  const text = head + tail // 10,000 chars total
  const input = [{ role: 'user' as string, content: text }]
  const origLast = input[0]!.content
  const result = lastMessagesThatFit(input, 1000)
  expect((result.messages[0]!.content as string).length).toBe(1000)
  expect((result.messages[0]!.content as string)).toBe('H'.repeat(900) + 'T'.repeat(100))
  expect(result.truncated).toBe(true)
  expect(input[0]!.content).toBe(origLast) // input not mutated
})

test('lastMessagesThatFit keeps system whole and cuts last message so total fits', () => {
  const sysText = 's'.repeat(600)
  const userText = 'u'.repeat(1000)
  const input = [
    { role: 'system' as string, content: sysText },
    { role: 'user' as string, content: userText },
  ]
  const result = lastMessagesThatFit(input, 1000)
  expect((result.messages[0]!.content as string)).toBe(sysText) // system kept whole
  const lastContent = result.messages[1]!.content as string
  expect(lastContent.length).toBe(400)
  expect(sysText.length + lastContent.length).toBe(1000)
  expect(result.truncated).toBe(true)
})

test('lastMessagesThatFit does not mutate the input when truncating', () => {
  const sysText = 's'.repeat(600)
  const longText = 'l'.repeat(5000)
  const input = [
    { role: 'system' as string, content: sysText },
    { role: 'user' as string, content: longText },
  ] as any[]
  const origSysContent = (input[0].content as string).slice()
  const origUserContent = (input[1].content as string).slice()
  lastMessagesThatFit(input, 1000)
  expect((input[0].content as string)).toBe(origSysContent) // system not mutated
  expect((input[1].content as string)).toBe(origUserContent) // last not mutated by shortening
})
