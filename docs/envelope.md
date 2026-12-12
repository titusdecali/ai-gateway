# Calling the gateway

The gateway has two call endpoints. `POST /v1/run` takes the gateway's own request format, called the envelope. `POST /v1/chat/completions` takes the OpenAI chat format, so an existing OpenAI client works with a changed base URL and a few headers.

Every call needs three things: a gateway token, a namespace, and a request id. The examples use `https://gateway.example.com` and the token `gw_...`. Replace both. For a local trial, use `http://localhost:8787`.

## The three things every call needs

| What | Where it goes | Meaning |
|---|---|---|
| Token | `Authorization: Bearer gw_...` | Who you are. An admin or `gw token` gives you one. See [sign-in.md](sign-in.md) and [cli.md](cli.md). |
| Namespace | `namespace` field, or header `X-GW-Namespace` | The feature or project this call belongs to, for example `billing.invoice-summary`. An admin must register it first. Spend, caps, and rules are tracked per namespace. |
| Request id | `request_id` field, or header `X-GW-Request-Id` | A new UUID for every call. The gateway refuses an id that the same token already used in the last 24 hours. |

A namespace has 1 to 5 parts of lowercase letters, digits, or hyphens, joined by dots.

You also choose how the model is picked. Set exactly one of:

- `tier`: one of `free`, `cheapest`, `fast-cheap`, `fast-smart`, `smartest`. The gateway picks the model and falls back to the next one if a provider fails. See [tiers-and-catalog.md](tiers-and-catalog.md).
- `model`: one catalog id from `GET /v1/models`, for example `openai/gpt-x`. Use it only when you must pin one model. There is no fallback to another model.

## Native call: `POST /v1/run`

```
curl https://gateway.example.com/v1/run \
  -H "Authorization: Bearer gw_..." \
  -H "Content-Type: application/json" \
  -d '{
    "envelope_version": "1",
    "namespace": "billing.invoice-summary",
    "tier": "fast-cheap",
    "request_id": "'"$(uuidgen)"'",
    "purpose": "nightly invoice summary",
    "input": {
      "messages": [{ "role": "user", "content": "Summarize this invoice." }],
      "max_output_tokens": 200
    },
    "metadata": { "ticket": "T-1" }
  }'
```

Expected, status 200:

```json
{
  "request_id": "3EA8D28E-3BF3-493B-BE3B-06CB6AB8DE25",
  "model": "fake/echo",
  "provider": "fake",
  "output": { "text": "Hello from the fake provider.", "finish_reason": "stop" },
  "usage": { "input_tokens": 12, "output_tokens": 6, "cached_tokens": 0, "cost_usd": 0.000024, "cost_source": "computed" }
}
```

`model` is the model that answered. If the first choice failed and the gateway fell back, this is the fallback. `cost_source` is `provider_reported` when the provider sent a cost, and `computed` when the gateway worked it out from catalog prices.

### Fields

| Field | Required | Notes |
|---|---|---|
| `envelope_version` | yes | The text `"1"`. |
| `namespace` | yes | See above. |
| `tier` or `model` | one of them | See above. |
| `request_id` | yes | Printable ASCII with no spaces, up to 200 characters. A UUID is best. |
| `input.messages` | yes | A list with at least one `{ "role", "content" }`. `content` may be text or a list of parts. |
| `input.max_output_tokens` | no | A number, 0 or more. |
| `input.temperature` | no | A number, 0 or more. |
| `input.stream` | no | `true` to stream. See below. |
| `purpose` | no | Up to 500 characters of plain text. Stored in the log. Some rules can require it. |
| `metadata` | no | A JSON object, up to 2 KB. Stored in the log. Put ids in it, not text. |

Any other field is refused. A field in the wrong place is refused with a hint. For example, `stream` at the top level gets the fix "Move "stream" to "input.stream"".

The native format cannot send tools. Use the OpenAI endpoint for tool calls.

## Streaming

Set `"stream": true` inside `input`. The answer is a stream of server-sent events in the OpenAI chunk format, ending with `data: [DONE]`. The last chunk before it holds the `usage` counts.

```
curl -N https://gateway.example.com/v1/run \
  -H "Authorization: Bearer gw_..." -H "Content-Type: application/json" \
  -d '{"envelope_version":"1","namespace":"billing.invoice-summary","tier":"fast-cheap","request_id":"'"$(uuidgen)"'","input":{"messages":[{"role":"user","content":"hi"}],"stream":true}}'
```

Expected:

```
data: {"id":"fake-1","object":"chat.completion.chunk","model":"echo","choices":[{"index":0,"delta":{"role":"assistant","content":"Hello from "},"finish_reason":null}]}

data: {"id":"fake-1","object":"chat.completion.chunk","model":"echo","choices":[{"index":0,"delta":{"content":"the fake provider."},"finish_reason":"stop"}]}

data: {"id":"fake-1","object":"chat.completion.chunk","model":"echo","choices":[],"usage":{"prompt_tokens":12,"completion_tokens":6,"total_tokens":18}}

data: [DONE]
```

The response header `x-gw-model` names the gateway model id.

Fallback happens only before the first byte. If the provider fails after the stream has started, the caller gets an error event and the stream ends. Send a new `request_id` to try again. A stream that waits more than 60 seconds for the first byte, or goes 90 seconds with no data, is cut.

## OpenAI-format call: `POST /v1/chat/completions`

Use this with an OpenAI SDK. Point the SDK's base URL at `https://gateway.example.com/v1`, use the gateway token as the API key, and add these headers:

| Header | Required | Meaning |
|---|---|---|
| `X-GW-Namespace` | yes, unless the token allows exactly one namespace | The namespace. A token for one app fills it in. |
| `X-GW-Request-Id` | no | A new UUID for every call. Set it per request, not once per client. Without it the gateway makes one, and a retried call is not recognized as the same call. |
| `X-GW-Tier` | one of tier or model | The tier. When it is set, the `model` field in the body is ignored. A tier name in the `model` field (`"model": "fast-smart"`) works too, and a token limited to one tier uses it on its own. `GET /v1/models` lists the tiers first. |
| `X-GW-Purpose` | no | The purpose text. |

```
curl https://gateway.example.com/v1/chat/completions \
  -H "Authorization: Bearer gw_..." -H "Content-Type: application/json" \
  -H "X-GW-Namespace: billing.invoice-summary" -H "X-GW-Tier: fast-cheap" \
  -H "X-GW-Request-Id: $(uuidgen)" \
  -d '{"model":"ignored","messages":[{"role":"user","content":"Say hi"}]}'
```

Expected, with the header `x-gw-model: fake/echo`:

```json
{"id":"fake-1","object":"chat.completion","model":"echo","choices":[{"index":0,"message":{"role":"assistant","content":"Hello from the fake provider."},"finish_reason":"stop"}],"usage":{"prompt_tokens":12,"completion_tokens":6,"total_tokens":18}}
```

The `model` in the body is the provider's name for the model. The gateway's own id is in `x-gw-model`.

Only these body fields reach the provider: `messages`, `model` (when no tier is set), `max_tokens` or `max_completion_tokens`, `temperature`, `stream`, and `top_p`, `tools`, `tool_choice`, `parallel_tool_calls`, `response_format`, `stop`, `seed`, `presence_penalty`, `frequency_penalty`, `logit_bias`, `logprobs`, `top_logprobs`, `user`, `reasoning_effort`. Other fields are dropped without an error. A field such as `n` has no effect.

## From code

TypeScript, with `packages/sdk-ts`:

```ts
import { createGateway, GatewayError } from '@ai-gateway/sdk'

const gw = createGateway({ baseUrl: 'https://gateway.example.com', token: 'gw_...' })
try {
  const answer = await gw.run({
    namespace: 'billing.invoice-summary',
    tier: 'fast-cheap',
    messages: [{ role: 'user', content: 'Summarize this invoice.' }],
    purpose: 'nightly summary',
  })
  console.log(answer.text, answer.model, answer.usage.costUsd)
} catch (e) {
  if (e instanceof GatewayError) console.error(e.code, e.message, e.fix, e.status)
  else throw e
}
```

Python, with `packages/sdk-py`:

```python
from ai_gateway import Gateway, GatewayError

gw = Gateway("https://gateway.example.com", "gw_...")
try:
    answer = gw.run(
        namespace="billing.invoice-summary",
        tier="fast-cheap",
        messages=[{"role": "user", "content": "Summarize this invoice."}],
        purpose="nightly summary",
    )
    print(answer.text, answer.model, answer.usage)
except GatewayError as e:
    print(e.code, e.status, e.fix)
```

Both helpers make a new request id for every call and have `stream(...)`, `models()`, and `tiers()`. Both can also build the settings for the official `openai` package: `gw.openaiOptions({...})` in TypeScript and `gw.openai_kwargs(...)` in Python. Their READMEs show the details.

## Errors

Every error has the same JSON shape. `fix` says what to do.

```json
{ "error": { "code": "tier_unknown", "message": "Tier \"best\" does not exist.", "fix": "Use one of: free, cheapest, fast-cheap, fast-smart, smartest." } }
```

| Code | HTTP | Meaning and what to do |
|---|---|---|
| `envelope_invalid` | 400 | The body or headers are wrong. Read `message`. A body over 10 MB is HTTP 413 with this code. |
| `namespace_missing` | 400 | No namespace was sent. |
| `namespace_not_registered` | 400 | The namespace does not exist. Ask an admin to register it. |
| `tier_unknown` | 400 | The tier name is wrong. |
| `tier_and_model_both_set` | 400 | Send only one of them. |
| `token_invalid` | 401 | The token is missing, wrong, revoked, or its owner is turned off. |
| `token_expired` | 401 | Get a new token with `gw token`, or ask an admin. |
| `token_scope_denied` | 403 | The token may not use this namespace, tier, or pinned model. The message lists what it may use. |
| `model_not_allowed` | 403 | The token has a model list and this model is not on it. |
| `rule_blocked` | 403 | A content rule stopped the call. The message names the rule. See [rules.md](rules.md). |
| `request_id_reused` | 409 | This token already used this id in the last 24 hours. Send a new UUID. |
| `budget_exceeded` | 429 | A cap is reached. The message says which one and when it resets. See [budgets-and-alerts.md](budgets-and-alerts.md). |
| `provider_error` | 502 | Every model that could serve the call failed. The message does not include the provider's own text. |
| `no_model_available` | 503 | No active model with a working key fits this call. Ask an admin to check keys and the catalog. |
| `internal_error` | 500 | A gateway fault. Try again. If it keeps happening, look at the server log. |
| `not_found` | 404 | No such path. |

Retries: after `provider_error` from a timeout or a dropped connection, the provider may have charged for the call. Use a new `request_id` when you retry. After an error that happened before any provider was called, the gateway frees the id, and the same id can be sent again.

## Look before you call

```
curl https://gateway.example.com/v1/models -H "Authorization: Bearer gw_..."
curl "https://gateway.example.com/v1/tiers?namespace=billing.invoice-summary" -H "Authorization: Bearer gw_..."
```

`/v1/models` lists the models your token may use, with prices, scores, and `can_pin`. `/v1/tiers` lists each tier you may use, the model it picks now, and its fallbacks. These two calls write no log row.
