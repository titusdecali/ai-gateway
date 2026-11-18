import { Hono } from 'hono'
import { parseNative, parseOpenAI } from './envelope'
import { handleCall, type Deps } from './pipeline'

export function createApp(deps: Deps): Hono {
  const app = new Hono()

  app.get('/healthz', (c) => c.json({ ok: true }))

  // A body that is not JSON becomes `undefined`. The parser then rejects it as
  // envelope_invalid, inside handleCall, so the rejection is logged with the actor.
  app.post('/v1/run', async (c) => {
    const body: unknown = await c.req.json().catch(() => undefined)
    return handleCall(deps, c.req.header('authorization'), () => parseNative(body), 'native')
  })

  app.post('/v1/chat/completions', async (c) => {
    const body: unknown = await c.req.json().catch(() => undefined)
    return handleCall(deps, c.req.header('authorization'), () => parseOpenAI(body, (name) => c.req.header(name)), 'openai')
  })

  return app
}
