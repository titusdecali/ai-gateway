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
  const body = (await c.req.json()) as { model?: string; stream?: boolean }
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
  return c.json({
    id: 'fake-1', object: 'chat.completion', model,
    choices: [{ index: 0, message: { role: 'assistant', content: 'Hello from the fake provider.' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 12, completion_tokens: 6, total_tokens: 18 },
  })
})
// A model list in OpenRouter's shape, so a catalog source can be pointed at this server.
app.get('/v1/models', (c) => c.json({ data: [
  { id: 'echo', context_length: 8000, architecture: { input_modalities: ['text'] }, pricing: { prompt: '0.000001', completion: '0.000002' } },
  { id: 'fail-always', context_length: 8000, architecture: { input_modalities: ['text'] }, pricing: { prompt: '0.0000001', completion: '0.0000001' } },
] }))
serve({ fetch: app.fetch, port })
console.log(`Fake provider on http://localhost:${port}/v1`)
