import { describe, expect, it } from 'vitest'
import { blocks, spans } from '../src/report-text'

describe('report text', () => {
  it('reads headings, bullets, paragraphs and bold', () => {
    expect(blocks('## Summary:\nSpend was **$3.00**.\n\n- one\n- two **b**\n1. three\nLast line')).toEqual([
      { kind: 'heading', spans: [{ text: 'Summary', bold: false }] },
      { kind: 'text', spans: [{ text: 'Spend was ', bold: false }, { text: '$3.00', bold: true }, { text: '.', bold: false }] },
      { kind: 'list', items: [[{ text: 'one', bold: false }], [{ text: 'two ', bold: false }, { text: 'b', bold: true }], [{ text: 'three', bold: false }]] },
      { kind: 'text', spans: [{ text: 'Last line', bold: false }] },
    ])
  })
  it('keeps markup in an answer as plain text', () => {
    expect(blocks('<img src=x onerror=alert(1)>')).toEqual([{ kind: 'text', spans: [{ text: '<img src=x onerror=alert(1)>', bold: false }] }])
  })
  it('keeps a lone ** as text', () => {
    expect(spans('2 ** 3')).toEqual([{ text: '2 ** 3', bold: false }])
  })
})
