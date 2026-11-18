# Adding a provider

A provider needs two small parts. A **provider adapter** sends a call and reads the answer. A **catalog source** lists the provider's models and prices for the sync. Both are registered by the same id. Adding a provider is a code change and a release. There is no setting for it in the dashboard.

Providers that exist: `openrouter`, `openai`, `zenmux`, `google`, `anthropic`.

Use this page if you run the gateway from source and want to add a provider that speaks the OpenAI chat format (most do). A provider with its own format needs a longer adapter, described at the end.

## Before you start

Read the provider's own documentation for four facts:

1. The base URL for chat completions, for example `https://api.example.com/v1`.
2. The name of the output limit field its OpenAI-format endpoint accepts: `max_tokens` or `max_completion_tokens`. If the documentation is not clear, check with a real call. A wrong name makes the provider refuse the field, or ignore it.
3. Whether a streamed answer includes token usage by itself, or only when `stream_options.include_usage` is sent.
4. Whether the answer tells the cost. Most providers do not. Then the gateway computes the cost from catalog prices.

## Step 1: the adapter

In `packages/gateway/src/providers/index.ts`, add one line to `PROVIDERS`:

```ts
acme: openAICompatible({
  id: 'acme',
  baseUrl: 'https://api.acme.example/v1',
  maxTokensField: 'max_completion_tokens', // or 'max_tokens'
  streamUsageOption: true, // send stream_options.include_usage
  // reportedCost: (usage) => ..., // only if the answer carries the cost in USD
}),
```

The adapter sends `Authorization: Bearer <key>`, the model id, the messages, the output limit under the field name you chose, and the allowed passthrough fields. It reads the text, the finish reason, and the usage. It turns an error answer into a clean error: HTTP 5xx, 429, a timeout, a dropped connection, and an unusable 200 answer move the call to the next model. A 4xx other than 429 does not. It also sets time limits (120 s for a whole answer; 60 s to the first byte and 90 s between chunks for a stream).

The provider's own error text is never sent to the caller. It goes to the log row, with the key scrubbed out.

## Step 2: the catalog source

In `packages/gateway/src/catalog/sources/`, add a file that exports a `CatalogSource`:

```ts
import { getJson, positiveInt, record, SourceError, strings, type CatalogSource } from './types'

export const acmeSource: CatalogSource = {
  provider: 'acme',
  async list(apiKey, fetchFn) {
    const data = record(await getJson(fetchFn, 'https://api.acme.example/v1/models', { authorization: `Bearer ${apiKey}` })).data
    if (!Array.isArray(data)) throw new SourceError('the answer has no model list')
    return data.map(record).filter((m) => typeof m.id === 'string' && m.id !== '').map((m) => ({
      providerModelId: m.id as string,
      contextWindow: positiveInt(m.context_length),
      inputPrice: null,  // USD per million tokens, or null when the list has no price
      outputPrice: null,
      cachedInputPrice: null,
      modalities: strings(m.input_modalities).length > 0 ? strings(m.input_modalities) : ['text'],
    }))
  },
}
```

Register it in `catalog/sources/index.ts`:

```ts
export const SOURCES: Record<string, CatalogSource> = { /* ... */ acme: acmeSource }
```

Rules for a source:

- Prices are USD per **million** tokens. Convert if the provider lists per token.
- If the list has no prices, return `null`. The sync then looks for the model in OpenRouter's public price list under the id `acme/<model>`. If it finds none, the model stays `pending` until an admin sets a price.
- A provider that lists tiered prices by prompt size needs one price. Take the tier that starts at 0 tokens, and say so in a comment. Larger prompts then cost more than the catalog says.
- Throw `SourceError` for any failure. The message must not hold the key or the provider's answer body. `getJson` already follows that rule: its error holds the status only.
- Follow pages if the list has them, up to `MAX_PAGES` (20).

## Step 3: tests

Add tests next to the existing ones and run them with `pnpm --filter @ai-gateway/gateway test`:

- `test/providers.test.ts` shows how to test an adapter with a fake `fetch`: the request it sends, the answer it reads, the retryable status codes, and a streamed answer.
- `test/sources.test.ts` shows how to test a source with a recorded answer.

Save one real answer of each kind as a fixture in `test/fixtures/`. Remove the key and any account data from it first.

## Step 4: try it

1. Start the gateway with the new build.
2. Add a key for the provider: `POST /admin/api/keys` with `{"provider":"acme","label":"main","secret":"sk-..."}`. The Keys page lists the provider because it reads the `PROVIDERS` list (`GET /admin/api/providers`).
3. Run the sync: `POST /admin/api/sync`. Look for `"acme":{"ok":true,"added":<n>,...}`.
4. Approve a model on the Models page, or turn on auto-approve for `acme`.
5. Call it with a pinned model:

   ```
   curl https://gateway.example.com/v1/run -H "Authorization: Bearer gw_..." -H "Content-Type: application/json" \
     -d '{"envelope_version":"1","namespace":"dev.test","model":"acme/model-id","request_id":"'"$(uuidgen)"'","input":{"messages":[{"role":"user","content":"hi"}]}}'
   ```

6. Check the log row: the status, the token counts, and `cost_source`. If the cost is `0`, check the model's price.

Do these checks with a real key before you rely on the provider. A fake server proves the shape, not the provider's behavior.

## A provider with its own format

If the provider does not accept the OpenAI chat format, write an adapter that implements `ProviderAdapter` from `providers/types.ts`. It has one method, `call(request, apiKey, fetch)`, and returns either `{ kind: 'json', ... }` or `{ kind: 'stream', body, done }`. `providers/anthropic.ts` is the working example. It must:

- Translate the gateway's messages into the provider's request.
- Translate the answer back to the OpenAI shape, and the stream to OpenAI chunks, so callers see one format.
- Throw `ProviderError` for failures, with `retryable` set by the same rule as above.
- Refuse a request it cannot translate (for example one with tools, when the adapter handles text only). The gateway then tries the next model and nothing is billed.
- Treat a stream that ends before the provider's end marker as failed.

## Testing the fake provider

For a trial with no real key, the repository has an OpenAI-format fake server (`packages/gateway/scripts/fake-provider.ts`) and a seed script (`scripts/dev-seed.ts`). They need `GW_DEV_FAKE_PROVIDER=1` and a `sqlite:` database. Never set that variable in production.
