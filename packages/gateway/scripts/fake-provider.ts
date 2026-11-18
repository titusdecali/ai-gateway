import { serve } from '@hono/node-server'
import { Hono } from 'hono'

// An OpenAI-format server that answers every call. It lets a person run the gateway with no real key.
// Port: first command-line argument, else 8799.
const DEFAULT_PORT = 8799
const port = Number(process.argv[2] ?? DEFAULT_PORT)

const encoder = new TextEncoder()
const sse = (data: unknown) => encoder.encode(`data: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`)

const app = new Hono()
app.post('/v1/chat/completions', async (c) => {
  const body = (await c.req.json()) as { model?: string; stream?: boolean }
  const model = body.model ?? 'echo'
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
  return c.json({
    id: 'fake-1', object: 'chat.completion', model,
    choices: [{ index: 0, message: { role: 'assistant', content: 'Hello from the fake provider.' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 12, completion_tokens: 6, total_tokens: 18 },
  })
})
serve({ fetch: app.fetch, port })
console.log(`Fake provider on http://localhost:${port}/v1`)
