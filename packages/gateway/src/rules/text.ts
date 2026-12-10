// Token counts in the rule block are estimates. An exact count needs each provider's tokenizer.
// Four characters per token is the usual rough figure for English text.
export const CHARS_PER_TOKEN = 4

type Message = { role: string; content: unknown }

/** The text of one message: a string content, or the text parts of a content list. Other parts are ignored. */
function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const part of content) {
    const p = part as { type?: unknown; text?: unknown } | null
    if (p && p.type === 'text' && typeof p.text === 'string') parts.push(p.text)
  }
  return parts.join('\n')
}

/** All prompt text of a call, one message per line block. Images and other non-text parts are left out. */
export function promptText(messages: Message[]): string {
  return messages.map((m) => textOf(m.content)).filter((t) => t !== '').join('\n')
}

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN)
}

const isSystem = (m: Message) => m.role === 'system' || m.role === 'developer'

/** The newest `budget` chars of `content`. Text parts are cut from the first one, so the end stays. Nothing is mutated. */
function shortenContent(content: unknown, budget: number): unknown {
  if (typeof content === 'string') return content.slice(Math.max(0, content.length - Math.max(0, budget)))
  if (!Array.isArray(content)) return content
  const result = [...content]
  let left = Math.max(0, budget)
  for (let i = result.length - 1; i >= 0; i--) {
    const part = result[i] as { type?: unknown; text?: unknown }
    if (part?.type !== 'text' || typeof part.text !== 'string') continue
    const keep = Math.min(part.text.length, left)
    result[i] = { ...part, text: part.text.slice(part.text.length - keep) }
    left -= keep
  }
  return result
}

/**
 * Keeps the messages that fit in `maxChars` of text. System messages and the last message are
 * always kept. The oldest other messages are dropped first. Order is kept.
 * When those alone are over `maxChars`, the last message is cut from its start. The input is not changed.
 */
export function lastMessagesThatFit<M extends Message>(messages: M[], maxChars: number): { messages: M[]; truncated: boolean } {
  const size = (m: M) => textOf(m.content).length
  const lastIndex = messages.length - 1
  const keep = messages.map((m, i) => isSystem(m) || i === lastIndex)
  let used = messages.reduce((sum, m, i) => (keep[i] ? sum + size(m) : sum), 0)
  // Walk back from the newest message and keep each one that still fits.
  for (let i = lastIndex - 1; i >= 0; i--) {
    if (keep[i]) continue
    const s = size(messages[i]!)
    if (used + s > maxChars) break
    keep[i] = true
    used += s
  }
  const kept = messages.filter((_, i) => keep[i])
  // System messages and the last message can still be over the limit. Then the last message keeps its newest text.
  if (used > maxChars && lastIndex >= 0) {
    const last = messages[lastIndex]!
    const budget = Math.max(0, maxChars - (used - size(last)))
    kept[kept.length - 1] = { ...last, content: shortenContent(last.content, budget) } as M
    return { messages: kept, truncated: true }
  }
  return { messages: kept, truncated: kept.length < messages.length }
}
