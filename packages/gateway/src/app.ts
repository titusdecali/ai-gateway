import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { parseNative, parseOpenAI } from './envelope'
import { describeError, errorBody, fail } from './errors'
import { handleCall, type Deps } from './pipeline'

// Large enough for a long prompt with a few inline images.
// Small enough that one request cannot fill memory.
const MAX_BODY_BYTES = 10 * 1024 * 1024

export interface AppOptions {
  maxBodyBytes?: number
}

export function createApp(deps: Deps, options: AppOptions = {}): Hono {
  const app = new Hono()

  // No log row is written for an oversized body. No token has been checked yet,
  // so there is no actor to put in the row.
  const limit = bodyLimit({
    maxSize: options.maxBodyBytes ?? MAX_BODY_BYTES,
    onError: (c) => c.json(
      errorBody(fail('envelope_invalid', 'The request body is larger than 10 MB.', 'Send a smaller request. Move large files out of the prompt.')),
      413,
    ),
  })

  app.get('/healthz', (c) => c.json({ ok: true }))

  // A body that is not JSON becomes `undefined`. The parser then rejects it as
  // envelope_invalid, inside handleCall, so the rejection is logged with the actor.
  app.post('/v1/run', limit, async (c) => {
    const body: unknown = await c.req.json().catch(() => undefined)
    return handleCall(deps, c.req.header('authorization'), () => parseNative(body), 'native')
  })

  app.post('/v1/chat/completions', limit, async (c) => {
    const body: unknown = await c.req.json().catch(() => undefined)
    return handleCall(deps, c.req.header('authorization'), () => parseOpenAI(body, (name) => c.req.header(name)), 'openai')
  })

  // Last resort. handleCall already answers its own errors. Nothing from the error goes to the caller.
  app.onError((err, c) => {
    console.error(`gateway: unhandled error. ${describeError(err)}`)
    return c.json(
      errorBody(fail('internal_error', 'The gateway hit an internal error.', 'Try again. If it keeps failing, tell an admin and give them the request_id.')),
      500,
    )
  })

  // "not_found" is not in the error code table, so this body is built by hand.
  app.notFound((c) => c.json(
    { error: { code: 'not_found', message: 'No such endpoint.', fix: 'Use POST /v1/run or POST /v1/chat/completions.' } },
    404,
  ))

  return app
}
