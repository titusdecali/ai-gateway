import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { FAKE_PROVIDER_PORT } from '../src/config'

// An OpenAI-format server that answers every call. It lets a person run the gateway with no real key.
// The port is FAKE_PROVIDER_PORT, the same constant src/server.ts uses to find this server.
const port = FAKE_PROVIDER_PORT

const encoder = new TextEncoder()
const sse = (data: unknown) => encoder.encode(`data: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`)

const app = new Hono()
app.post('/v1/chat/completions', async (c) => {
  const body = (await c.req.json()) as { model?: string; stream?: boolean; messages?: { role: string; content: unknown }[] }
  const model = body.model ?? 'echo'
  // Model names that start with "fail-" return HTTP 500. They let a person see fallback work.
  if (model.startsWith('fail-')) return c.json({ error: { message: 'fake provider failure' } }, 500)
  if (body.stream === true) {
    // Two content chunks, then a chunk with usage, then the end marker.
    const frames = [
      { id: 'fake-1', object: 'chat.completion.chunk', model, choices: [{ index: 0, delta: { role: 'assistant', content: 'Hello from ' }, finish_reason: null }] },
      { id: 'fake-1', object: 'chat.completion.chunk', model, choices: [{ index: 0, delta: { content: 'the fake provider.' }, finish_reason: 'stop' }] },
      { id: 'fake-1', object: 'chat.completion.chunk', model, choices: [], usage: { prompt_tokens: 12, completion_tokens: 6, total_tokens: 18 } },
      '[DONE]',
    ]
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const f of frames) controller.enqueue(sse(f))
        controller.close()
      },
    })
    return new Response(stream, { headers: { 'content-type': 'text/event-stream' } })
  }
  // A dashboard report or question (src/admin/insights.ts): answer in the report's shape, so the panel
  // can be looked at with no real key. The text says plainly that no model read the numbers.
  const system = typeof body.messages?.[0]?.content === 'string' ? body.messages[0].content : ''
  const insight = system.startsWith('You write for the people who run an AI gateway')
  const content = system.startsWith('You turn a question about an AI gateway') ? askPlan()
    : !insight ? 'Hello from the fake provider.'
    : system.includes('```chart') ? askAnswer(system)
    : system.includes('## Summary')
      ? ['## Summary', 'This is sample text from the **fake provider**. No model read your numbers.', '## What changed', '- A real model lists the largest moves against the previous range here, each with both numbers.', '## Where the money goes', '- A real model names the namespaces, actors and models that hold most of the spend.', '## Reliability', '- A real model reports errors, fallbacks and rejected calls by provider.', '## What to check next', '- Add a real provider key, approve a model, and pick it for reports in Settings.'].join('\n')
      : 'Sample answer from the fake provider. No model read your numbers. Add a real provider key to get a real answer.'
  return c.json({
    id: 'fake-1', object: 'chat.completion', model,
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 12, completion_tokens: 6, total_tokens: 18 },
  })
})
// The Ask drawer's two calls (src/admin/insights.ts askQuestion). The plan is always the last 30 days
// by app; the answer charts the grouped rows the gateway sent, so the drawer shows a real chart.
function askPlan(): string {
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10)
  return JSON.stringify({ from: day(Date.now() - 29 * 86_400_000), to: day(Date.now()), groupBy: 'app', metric: 'spend', filter: {} })
}
function askAnswer(system: string): string {
  const text = 'Sample answer from the fake provider. No model read your numbers. The chart below shows the real spend by app the gateway sent with the question.'
  const m = /The grouped rows \(by app[^\n]*\n(.*)/.exec(system)
  let rows: { app: string; spendUsd: number }[] = []
  try { rows = m ? (JSON.parse(m[1]!) as { app: string; spendUsd: number }[]).slice(0, 6) : [] } catch { rows = [] }
  if (rows.length === 0) return text
  const chart = { type: 'bar', title: 'Spend by app, last 30 days', unit: 'usd', labels: rows.map((r) => r.app), series: [{ name: 'Spend', values: rows.map((r) => r.spendUsd) }] }
  return `${text}\n\n\`\`\`chart\n${JSON.stringify(chart)}\n\`\`\``
}

// A model list in OpenRouter's shape, so a catalog source can be pointed at this server.
app.get('/v1/models', (c) => c.json({ data: [
  { id: 'echo', context_length: 8000, architecture: { input_modalities: ['text'] }, pricing: { prompt: '0.000001', completion: '0.000002' } },
  { id: 'fail-always', context_length: 8000, architecture: { input_modalities: ['text'] }, pricing: { prompt: '0.0000001', completion: '0.0000001' } },
] }))
serve({ fetch: app.fetch, port })
console.log(`Fake provider on http://localhost:${port}/v1`)
