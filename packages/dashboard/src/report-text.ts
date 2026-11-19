// Turns a model's Markdown answer into blocks the page draws with its own elements.
// The text is never put on the page as HTML, so nothing in an answer can run as markup.
// Only what the report prompt asks for is understood: headings, bullets, paragraphs and bold.

export interface Span { text: string; bold: boolean }
export type Block =
  | { kind: 'heading'; spans: Span[] }
  | { kind: 'list'; items: Span[][] }
  | { kind: 'text'; spans: Span[] }

/** Splits a line on **bold** marks. A lone ** is kept as text. */
export function spans(line: string): Span[] {
  const parts = line.split('**')
  if (parts.length % 2 === 0) return [{ text: line, bold: false }]
  return parts.map((text, i) => ({ text, bold: i % 2 === 1 })).filter((s) => s.text !== '')
}

export function blocks(markdown: string): Block[] {
  const out: Block[] = []
  for (const raw of markdown.split('\n')) {
    const line = raw.trim()
    if (line === '') continue
    const heading = /^#{1,6}\s+(.*)$/.exec(line)
    const bullet = /^(?:[-*•]|\d+[.)])\s+(.*)$/.exec(line)
    if (heading) {
      out.push({ kind: 'heading', spans: spans(heading[1]!.replace(/:$/, '')) })
    } else if (bullet) {
      const last = out[out.length - 1]
      if (last?.kind === 'list') last.items.push(spans(bullet[1]!))
      else out.push({ kind: 'list', items: [spans(bullet[1]!)] })
    } else {
      out.push({ kind: 'text', spans: spans(line) })
    }
  }
  return out
}
