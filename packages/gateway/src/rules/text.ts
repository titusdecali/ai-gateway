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

/**
 * Keeps the messages that fit in `maxChars` of text. System messages and the last message are
 * always kept. The oldest other messages are dropped first. Order is kept.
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
  return { messages: kept, truncated: kept.length < messages.length }
}
