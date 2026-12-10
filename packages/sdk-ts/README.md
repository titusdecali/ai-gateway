# @ai-gateway/sdk

A small TypeScript helper for the AI gateway. It has no runtime dependencies.
It uses only `fetch`, `crypto.randomUUID`, `TextDecoder`, and streams.
It runs on Node 22, Bun, Deno, and Cloudflare Workers.

## Install

In this workspace, add `"@ai-gateway/sdk": "workspace:*"` to your package.
Then run `pnpm install`.

## Native call

```ts
import { createGateway, GatewayError } from '@ai-gateway/sdk'

const gw = createGateway({ baseUrl: 'https://gateway.example.com', token: 'gw_...' })

try {
  const answer = await gw.run({
    namespace: 'billing.invoice-summary',
    tier: 'fast-cheap', // free, cheapest, fast-cheap, fast-smart, or smartest. Or model: 'openai/gpt-x'. Set one, not both.
    messages: [{ role: 'user', content: 'Summarize this invoice.' }],
    purpose: 'nightly summary', // optional
  })
  console.log(answer.text, answer.model, answer.usage.costUsd)
} catch (e) {
  if (e instanceof GatewayError) console.error(e.code, e.message, e.fix, e.status, e.requestId)
  else throw e
}
```

Each call gets a new request id. Pass `requestId` to set your own.
The gateway accepts a request id once per token in 24 hours.

`token` can also be a function. It is called for every request.
It can be `async`. Use it for short-lived tokens.

```ts
const gw = createGateway({ baseUrl, token: async () => await getFreshToken() })
```

Other calls:

```ts
await gw.models()            // models this token may use
await gw.tiers('billing.invoice-summary') // tiers and their models. The namespace is optional.
```

## Streaming

`gw.stream()` returns an async iterator of text pieces.
After the loop ends, `usage` holds the token counts.

```ts
const stream = gw.stream({
  namespace: 'billing.invoice-summary',
  tier: 'fast-cheap',
  messages: [{ role: 'user', content: 'Write a short note.' }],
})
for await (const piece of stream) process.stdout.write(piece)
console.log(stream.model, stream.usage) // { inputTokens, outputTokens, cachedTokens }
```

If a provider fails after the stream has started, the loop throws a `GatewayError`
with code `provider_error`. Use a new request id to try again.
A stream can be read once.

## Use with the official `openai` package

`openaiOptions` gives the settings for `new OpenAI(...)`.
Its `fetch` adds one `X-GW-Request-Id` to each call. The package's own retries of a call (after a timeout, a 429, or a 5xx) keep that id, because the gateway accepts an id only once and a retry must not run the call twice. Retries are matched by their body and by the `x-stainless-retry-count` header the package sets.
Your own headers are kept.

```ts
import OpenAI from 'openai'

const client = new OpenAI(
  gw.openaiOptions({ namespace: 'billing.invoice-summary', tier: 'fast-cheap', purpose: 'demo' }),
)

const res = await client.chat.completions.create({
  model: 'ignored', // the tier header wins, but the package needs some value
  messages: [{ role: 'user', content: 'Hi' }],
})
```

## Tests

```
pnpm test
pnpm typecheck
```

The tests use a fake `fetch`. They make no network calls.
