# Provider API facts (models list, prices, chat, usage, errors)

Date of research: 2026-11-18. Source: each provider's official docs, read on that date. "not stated in docs" means the pages named below do not say it. Nothing here was tested against a live API.

Doc pages that were read for each provider are listed in that provider's section. OpenAI's docs moved: `platform.openai.com/docs/...` returns HTTP 403 to scripts, so the `developers.openai.com` pages were used.

---

## 1. OpenRouter

Pages: https://openrouter.ai/docs/api-reference/list-available-models , https://openrouter.ai/docs/guides/overview/models , https://openrouter.ai/docs/api-reference/overview , https://openrouter.ai/docs/use-cases/usage-accounting , https://openrouter.ai/docs/api-reference/streaming , https://openrouter.ai/docs/use-cases/byok , https://openrouter.ai/docs/api-reference/chat-completion , https://openrouter.ai/docs/guides/routing/routers/auto-router

### 1. Models list endpoint
- `GET https://openrouter.ai/api/v1/models`. Auth is "Optional" (works with no key). Source: https://openrouter.ai/docs/api-reference/list-available-models (table "Catalog endpoints").
- `GET /api/v1/models/user` needs a key and returns only models the key can use. Same page.
- Auth header when used: `Authorization: Bearer <OPENROUTER_API_KEY>` (https://openrouter.ai/docs/api-reference/overview).
- Default result is text-output models only. `output_modalities=all` gives everything (list page).
- Pagination is opt-in. Query params `offset` (default 0) and `limit` (max 1000). With both omitted the full list comes back and `links.next` is `null`. With paging, `limit` defaults to 500. Last page: `links.next` is `null`. Root shape: `{ "data": [...], "total_count": number, "links": { "next": string|null } }`. Source: https://openrouter.ai/docs/guides/overview/models ("Pagination").

### 2. Model entry shape
Fields in `data[]` (type table from https://openrouter.ai/docs/guides/overview/models):

| Meaning | Field | Type |
|---|---|---|
| model id | `id` | string |
| display name | `name` | string |
| context window (tokens) | `context_length` | number |
| input price | `pricing.prompt` | string |
| output price | `pricing.completion` | string |
| cached-input price (read) | `pricing.input_cache_read` | string |
| cached-input price (write) | `pricing.input_cache_write` | string |
| modalities | `architecture.input_modalities`, `architecture.output_modalities` | string[] (e.g. `["file","image","text"]`, `["text"]`) |
| max output tokens | `top_provider.max_completion_tokens` | number |

Other fields in the same table: `canonical_slug`, `created` (unix), `description`, `architecture` (also `tokenizer`), `top_provider` (also `is_moderated`), `per_request_limits`, `supported_parameters` (string[]), `default_parameters`.

Pricing object, copied from the docs:
```
{
  "prompt": string,           // Cost per input token
  "completion": string,       // Cost per output token
  "request": string,          // Fixed cost per API request
  "image": string,            // Cost per image input
  "web_search": string,       // Cost per web search operation
  "internal_reasoning": string,
  "input_cache_read": string,   // Cost per cached input token read
  "input_cache_write": string,  // Cost per cached input token write
  "overrides": PricingOverride[] // Optional conditional pricing overrides
}
```
Unit: "All pricing values are in USD per token/request/unit." So `prompt` and `completion` are USD per ONE token, as strings (example in docs: `"prompt": "0.00000028"`). Source: https://openrouter.ai/docs/guides/overview/models.

`pricing.overrides` (optional) holds conditional prices, with condition fields `min_prompt_tokens`, `utc_start`, `utc_end`, `utc_days`. Docs say: "top-level pricing keys always reflect price under default conditions" and consumers should skip overrides with condition fields they do not know. Same page.

The docs do not print one complete literal list entry. The type table above is the documented shape.

### 3. Free models and routers
- Free: models whose id ends in `:free` are separate catalog entries, with prompt and completion price `0` ("`0` (Free models and variants)" in the docs; prices are strings, so expect `"0"`). Source: https://openrouter.ai/docs/api-reference/list-available-models (sections "Sentinel prices..." and "Catalog variants vs. routing suffixes").
- Routers: `openrouter/auto`, `openrouter/auto-code`, `openrouter/fusion`, `typesafe/jev-router` set `pricing.prompt: "-1"` and `pricing.completion: "-1"`. Docs reason: the final cost depends on the model chosen at run time. Same page. The `min_price`/`max_price` filter text also mentions `-1` for dynamic routers.
- Routing suffixes (`:nitro`, `:floor`, `:exacto`) are not listed as separate entries (same page).

### 4. Chat endpoint
- `POST https://openrouter.ai/api/v1/chat/completions`. OpenAI-compatible. Base URL for OpenAI SDKs: `https://openrouter.ai/api/v1`. Sources: https://openrouter.ai/docs/api-reference/chat-completion , https://openrouter.ai/docs/use-cases/usage-accounting (SDK example uses that base URL).
- Header `Authorization: Bearer <OPENROUTER_API_KEY>`. Optional: `HTTP-Referer`, `X-OpenRouter-Title` (`X-Title` also accepted), `X-OpenRouter-Categories`. Source: https://openrouter.ai/docs/api-reference/overview.

### 5. Output limit field
`max_completion_tokens` (integer). `max_tokens` is marked deprecated, "use max_completion_tokens"; "some providers enforce a minimum of 16". Source: https://openrouter.ai/docs/api-reference/chat-completion (request schema).

### 6. Usage reporting
- Non-streamed (Chat Completions): `usage.prompt_tokens`, `usage.completion_tokens`, `usage.total_tokens`, `usage.prompt_tokens_details.cached_tokens` (read from cache), `usage.prompt_tokens_details.cache_write_tokens`, `usage.completion_tokens_details.reasoning_tokens`, `usage.cost`, `usage.is_byok`, `usage.cost_details.*`. Sources: https://openrouter.ai/docs/use-cases/usage-accounting , https://openrouter.ai/docs/api-reference/overview (type listing).
- Example from the docs:
  `{"object":"chat.completion.chunk","usage":{"completion_tokens":2,"completion_tokens_details":{"reasoning_tokens":0},"cost":0.95,"cost_details":{"upstream_inference_cost":19},"prompt_tokens":194,"prompt_tokens_details":{"cached_tokens":0,"cache_write_tokens":100,"audio_tokens":0},"total_tokens":196}}`
- Streamed: the last chunk before `[DONE]` carries `usage`. Quote: "every stream ends with an extra chunk that carries the `usage` object for the request, sent just before the `[DONE]` message." Source: https://openrouter.ai/docs/api-reference/streaming ("The final usage chunk (Chat Completions)").
- Nothing needs to be sent to get it. Quote: "On Chat Completions, `usage: { include: true }` and `stream_options: { include_usage: true }` parameters are deprecated and have no effect." Source: usage-accounting page.
- Cost in USD: yes, `usage.cost` (number). Docs call the unit "credits" ("Cost in credits"). The docs do not say 1 credit = 1 USD on that page; the pricing page says USD for per-token prices.

### 7. BYOK
- Docs for `usage.cost`: "`cost`: The total amount charged to your account". Docs for `cost_details.upstream_inference_cost`: "The actual cost charged by the upstream AI provider" (split into `upstream_inference_prompt_cost` and `upstream_inference_completions_cost` on Chat Completions). Source: https://openrouter.ai/docs/use-cases/usage-accounting ("Cost Breakdown").
- Extra fields: `usage.is_byok` (boolean), `cost_details.upstream_inference_cost`, `upstream_inference_prompt_cost`, `upstream_inference_completions_cost`, `server_tool_cost`. Source: https://openrouter.ai/docs/api-reference/overview (type listing).
- Quote on lookups by generation id: "the `upstream_inference_cost` field is only available for BYOK (Bring Your Own Key) requests. For all other requests it will be 0 or null." (usage-accounting page).
- BYOK fee: "The cost of using custom provider keys on OpenRouter is **5% of what the same model/provider would cost normally on OpenRouter**", with a free allowance (pay-as-you-go: $25,000 per month list-price cost). Source: https://openrouter.ai/docs/use-cases/byok.
- Not stated in docs: a sentence that says "with BYOK, `usage.cost` is only OpenRouter's fee". Reading the two quotes together, `cost` is what OpenRouter charges the account and `upstream_inference_cost` is what the provider charged the user's own key. Treat this as an inference, not a doc statement. A gateway should test it once with a real BYOK call.

### 9. Mid-stream errors
Chat Completions: HTTP stays 200. The stream ends with a chunk that has a top-level `error` and `finish_reason: "error"`:
`data: {"id":"cmpl-abc123","object":"chat.completion.chunk","created":1234567890,"model":"openai/gpt-4o","provider":"openai","error":{"code":502,"message":"Provider disconnected unexpectedly"},"choices":[{"index":0,"delta":{"content":""},"finish_reason":"error"}]}`
The error can be the first and only event. Source: https://openrouter.ai/docs/api-reference/streaming ("Errors after the response is committed"). Also: SSE comment lines such as `: OPENROUTER PROCESSING` appear; skip lines starting with `:` before `JSON.parse` (same page).

---

## 2. OpenAI

Pages: https://developers.openai.com/api/reference/resources/models/methods/list , https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create , https://developers.openai.com/api/docs/guides/reasoning , https://developers.openai.com/api/docs/pricing

### 1. Models list endpoint
- `GET https://api.openai.com/v1/models`. Header `Authorization: Bearer $OPENAI_API_KEY`. Needs a key (the doc example always sends it; no keyless use is stated). Pagination: no parameters shown; not stated in docs. Source: https://developers.openai.com/api/reference/resources/models/methods/list.

### 2. Model entry shape
```
{ "id": "model-id-0", "object": "model", "created": 1686935002, "owned_by": "organization-owner", "shutdown_date": null }
```
Wrapper: `{"object":"list","data":[...]}`. `id` string, `created` integer unix seconds, `owned_by` string, `shutdown_date` string or null. Source: same list page.
- Display name: none. Context window: none. Prices: none. Cached price: none. Modalities: none. The models endpoint carries no prices. Prices are on the pricing page (https://developers.openai.com/api/docs/pricing) as HTML, not in the API.

### 3. Free / router
Not stated in docs (no free flag, no router pseudo-model in the list reference).

### 4. Chat endpoint
`POST https://api.openai.com/v1/chat/completions`, header `Authorization: Bearer $OPENAI_API_KEY`. This is the native OpenAI body. Base URL for SDKs: `https://api.openai.com/v1`. Source: chat create page above.

### 5. Output limit field
- `max_completion_tokens`: "An upper bound for the number of tokens that can be generated for a completion, including visible output tokens and reasoning tokens."
- `max_tokens`: "Deprecated. ... This value is now deprecated in favor of max_completion_tokens, and is not compatible with o-series models." Source: chat create page.
- Which models reject `max_tokens`: the docs name only "o-series models". No full list of GPT-5-class or other models is given. Not stated in docs.
- Whether `max_completion_tokens` is accepted by ALL current chat models: not stated in docs. The parameter is documented on the chat completions endpoint generally with no model exceptions listed. The Responses API uses a different name, `max_output_tokens` (https://developers.openai.com/api/docs/guides/reasoning).

### 6. Usage reporting
- Non-streamed: `usage.prompt_tokens`, `usage.completion_tokens`, `usage.total_tokens`, `usage.prompt_tokens_details.cached_tokens` (also `audio_tokens`), `usage.completion_tokens_details.reasoning_tokens` (also `audio_tokens`, `accepted_prediction_tokens`, `rejected_prediction_tokens`). Source: chat create page example response.
- Streamed: send `stream_options: {"include_usage": true}`. Quote: "If set, an additional chunk will be streamed before the data: [DONE] message. The usage field on this chunk shows the token usage statistics for the entire request, and the choices field will always be an empty array. All other chunks will also include a usage field, but with a null value. NOTE: If the stream is interrupted, you may not receive the final usage chunk." Same page.
- Cost in USD in the answer: no. Not in the response shape.

### 9. Mid-stream errors (Chat Completions)
Not stated in docs. The chat reference lists no error chunk shape.

---

## 3. Anthropic

Pages: https://platform.claude.com/docs/en/api/models/list (the old `docs.anthropic.com/en/api/models-list` redirects there), https://platform.claude.com/docs/en/api/messages/create , https://docs.anthropic.com/en/api/messages-streaming , https://docs.anthropic.com/en/api/versioning , https://platform.claude.com/docs/en/manage-claude/authentication , https://platform.claude.com/docs/en/cli-sdks-libraries/libraries/openai-sdk (old URL `docs.anthropic.com/en/api/openai-sdk` redirects there)

### 1. Models list endpoint
- `GET https://api.anthropic.com/v1/models`. Needs a key (no keyless use stated).
- Headers in the doc curl: `anthropic-version: 2026-10-21` and `Authorization: Bearer $ANTHROPIC_API_KEY`. The auth page says keys are sent "as a bearer token in the Authorization header" and that the "legacy `x-api-key: YOUR_API_KEY` header" is still accepted in place of it. Sources: models list page; https://platform.claude.com/docs/en/manage-claude/authentication.
- `anthropic-version` is described as optional on the list page but "you must send an `anthropic-version` request header" on the versioning page (https://docs.anthropic.com/en/api/versioning). Send it. Docs show latest value `2026-10-21`; the older value `2023-06-01` is also on the version history. Whether `2023-06-01` is still accepted is not stated in docs.
- Also `anthropic-workspace-id` (optional, only for credentials that span workspaces).
- Pagination: cursor. Params `limit` (default 20, 1 to 1000), `after_id`, `before_id`. Response has `first_id`, `last_id`, `has_more` (boolean). Next page: send `after_id=last_id`. Last page: `has_more` is false. Extra filter: `lifecycle` (array of `active`, `deprecated`, `retired`; default shows active + deprecated).

### 2. Model entry shape
Fields of `ModelInfo` (list page): `type` ("model"), `id`, `display_name`, `created_at` (RFC 3339), `max_input_tokens` (number or null), `max_tokens` (number or null, "Maximum value for the max_tokens parameter when using this model"), `capabilities` (object of capability name to `{ "supported": bool, ... }`), `lifecycle` (`active`/`deprecated`/`retired`), `line` (`haiku`/`sonnet`/`opus`/`fable`/`mythos` or null), `deprecated_at`, `retires_at`.
Doc example fragment: `"created_at":"2026-09-21T00:00:00Z","display_name":"Claude Opus 5.5","lifecycle":"active","line":"opus","max_input_tokens":0,"max_tokens":0,"type":"model"` (the zeros are placeholder values in the docs).
- Model id: `id`. Name: `display_name`. Context window: `max_input_tokens`. Prices: none in the endpoint (no input, output, or cached price field). Modalities: no `modalities` field; image/PDF support is under `capabilities`. Price unit: not applicable.

### 3. Free / router
Not stated in docs (no free flag, no router model).

### 4. Chat endpoint (native)
`POST https://api.anthropic.com/v1/messages`. Headers in doc curl: `Content-Type: application/json`, `anthropic-version: 2026-10-21`, `Authorization: Bearer $ANTHROPIC_API_KEY` (legacy `x-api-key` also accepted). Source: https://platform.claude.com/docs/en/api/messages/create. It does NOT accept the OpenAI chat-completions body.

### 5. Output limit field
`max_tokens` (required, number, minimum 0; "Set to 0 to populate the prompt cache without generating a response"). Per-model maximum is `max_tokens` in the models list entry.

### 6. Usage reporting
- Non-streamed `usage`: `input_tokens`, `output_tokens`, `cache_creation_input_tokens`, `cache_read_input_tokens`, `cache_creation.ephemeral_5m_input_tokens`, `cache_creation.ephemeral_1h_input_tokens`, `output_tokens_details.thinking_tokens`, `server_tool_use.{web_search_requests,web_fetch_requests}`, `service_tier`, `inference_geo`, `speed`. Source: create page example response.
- Streamed: nothing extra to send; usage is always in the events. `message_start` carries `message.usage` (docs example: `{"input_tokens":25,"output_tokens":1}`); `message_delta` carries `usage` with `output_tokens`, and "The token counts shown in the usage field of the message_delta event are cumulative" (https://docs.anthropic.com/en/api/messages-streaming). The doc example of `message_delta` shows only `output_tokens`. Whether `message_start` and `message_delta` also carry the cache fields in a stream is not shown in the example; not stated in docs on that page.
- Cost in USD: no field.

### 8. Messages API details
- Request body (create page): `model` (string, required), `max_tokens` (required), `messages` (array of `{role: "user"|"assistant", content: string | blocks}`, required), `system` (string or array of text blocks), `stream` (boolean), `stop_sequences`, `metadata.user_id`, `service_tier` (`auto`|`standard_only`), `thinking`, `tools`, `cache_control`, and a structured-output option of type `json_schema` (its parent field name was not checked).
- IMPORTANT: `temperature`, `top_p`, `top_k` are not on the current create page. The versioning page says for API version 2026-10-21: "The `temperature`, `top_p`, and `top_k` request parameters are removed. A request that sends any of them returns a 400 error on every model." Under older versions they exist. A gateway that forwards `temperature` must omit it for version 2026-10-21, or send an older `anthropic-version`. (https://docs.anthropic.com/en/api/versioning)
- Assistant-turn prefill returns a 400 error (create page, "Prefill not supported").
- Response (create page): `{ id: "msg_...", type: "message", role: "assistant", model, content: [ {type:"text", text, citations} ... ], stop_reason: "end_turn", stop_sequence: null, stop_details, usage: {...} }`. Other `stop_reason` values are not listed in the text I read; "end_turn" is the one in the example.
- Stream events (messages-streaming page): `message_start` (Message with empty `content`, has `usage`), then per content block `content_block_start`, any number of `content_block_delta` (e.g. `delta.type: "text_delta"`, `delta.text`), `content_block_stop`; then one or more `message_delta` (`delta.stop_reason`, `delta.stop_sequence`, `usage.output_tokens`, cumulative); then `message_stop`. `ping` events can appear anywhere. Each SSE message has `event: <name>` and `data: {"type": "<name>", ...}`.
- OpenAI-compatible endpoint: yes, official. Base URL `https://api.anthropic.com/v1/` (SDK `base_url`); chat path under it is the OpenAI SDK path `/chat/completions` (the docs show the SDK base URL only; the literal path is not printed). Source: https://platform.claude.com/docs/en/cli-sdks-libraries/libraries/openai-sdk.
  Limits stated there:
  - "primarily intended to test and compare model capabilities, and is not considered a long-term or production-ready solution for most use cases."
  - Prompt caching is not supported on it. Audio and file input: 400 error. `response_format` accepts only `json_schema` with `strict: true`; `json_object` or `text` returns 400. `n` must be 1. `strict` for function calling is ignored. System/developer messages are hoisted into the top-level `system`.
  - `max_tokens` and `max_completion_tokens`: both "Fully supported". `stream`, `stream_options`: "Fully supported".
  - `temperature`: 0 to 1, capped at 1; on Claude 4.7 and later models, any value below 1 returns 400 (omit it). `top_p`: on 4.7 and later, any value other than 0.99 returns 400.
  - Response `usage.prompt_tokens`, `usage.completion_tokens`, `usage.total_tokens`: "Fully supported". `usage.prompt_tokens_details` and `usage.completion_tokens_details`: "Always empty" (so no cached-token count through this endpoint).
  - "Most unsupported fields are silently ignored rather than producing errors."

### 9. Mid-stream errors
`event: error` with `data: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}`. Docs: "normally correspond to an HTTP 529 in a non-streaming context". Source: https://docs.anthropic.com/en/api/messages-streaming ("Error events").

---

## 4. Google AI Studio (Gemini API)

Pages: https://ai.google.dev/api/models , https://ai.google.dev/api/models/list-models , https://ai.google.dev/api/generate-content , https://ai.google.dev/gemini-api/docs/openai , https://ai.google.dev/gemini-api/docs/pricing , https://ai.google.dev/gemini-api/docs/models

### 1. Models list endpoint
- Native: `GET https://generativelanguage.googleapis.com/v1beta/models`. Doc example: `curl https://generativelanguage.googleapis.com/v1beta/models?key=$GEMINI_API_KEY` (key as query parameter). Other doc pages show header `x-goog-api-key: $GEMINI_API_KEY` for generate calls (https://ai.google.dev/gemini-api/docs/tokens). Needs a key. Source: https://ai.google.dev/api/models/list-models.
- Pagination: `pageSize` (default 50, "at most 1000 models per page"), `pageToken`. Response has `models` and `nextPageToken`. Last page: "If this field is omitted, there are no more pages."
- OpenAI-compatible list: `GET https://generativelanguage.googleapis.com/v1beta/openai/models` with `Authorization: Bearer GEMINI_API_KEY`. The entry shape of this endpoint is not printed in the docs; not stated in docs. Source: https://ai.google.dev/gemini-api/docs/openai ("List models").

### 2. Model entry shape (native)
Resource `Model` (https://ai.google.dev/api/models): `name` (string, `models/{model}`, example `models/gemini-1.5-flash-001`), `baseModelId` (string, "pass this to the generation request"), `version`, `displayName` (string), `description`, `inputTokenLimit` (integer), `outputTokenLimit` (integer), `supportedGenerationMethods` (string array, e.g. `generateContent`), `temperature`, `maxTemperature`, `topP`, `topK`, `thinking` (boolean).
- Model id: `baseModelId` (or `name` with `models/` prefix). Display name: `displayName`. Context window: `inputTokenLimit`. Output limit: `outputTokenLimit`. Prices: none in the endpoint. Cached price: none. Modalities: no field in this resource; `supportedGenerationMethods` only tells methods. Price unit: not applicable.
- Prices exist only as a docs page: https://ai.google.dev/gemini-api/docs/pricing , table header "Paid Tier, per 1M tokens in USD", rows "Input price", "Output price (including thinking tokens)", "Context caching price". Some prices change on a date (e.g. "$2.00 through November 30, 2026. $4.00 starting December 1, 2026"). Not machine-readable.

### 3. Free / router
Free tier is marked only on the pricing page ("Free Tier" column, "Not available" for some models). No flag in the models endpoint. No router/auto pseudo-model stated in docs.

### 4. Chat endpoint
- OpenAI-compatible: `POST https://generativelanguage.googleapis.com/v1beta/openai/chat/completions`, header `Authorization: Bearer $GEMINI_API_KEY`. Base URL: `https://generativelanguage.googleapis.com/v1beta/openai/`. Docs say: "Support for the OpenAI libraries is still in beta". Source: https://ai.google.dev/gemini-api/docs/openai.
- Native: `POST /v1beta/models/{model}:generateContent` and `:streamGenerateContent` (https://ai.google.dev/api/generate-content). Native body is not the OpenAI body.

### 5. Output limit field
Native: `generationConfig.maxOutputTokens` (integer). OpenAI-compatible: the page does not document `max_tokens` or `max_completion_tokens` support; not stated in docs.

### 6. Usage reporting
- Native non-streamed `usageMetadata`: `promptTokenCount`, `candidatesTokenCount`, `cachedContentTokenCount`, `toolUsePromptTokenCount`, `thoughtsTokenCount`, `totalTokenCount`, plus `promptTokensDetails`, `cacheTokensDetails` (arrays by modality). Note: "When `cached_content` is set, [promptTokenCount] is still the total effective prompt size", so it includes cached tokens. Source: https://ai.google.dev/api/generate-content.
- Native streamed: whether each chunk carries `usageMetadata` is not stated in docs on that page.
- OpenAI-compatible stream: the docs example uses `stream_options={'include_usage': True}` and reads `chunk.usage`. The exact JSON field names of the compatible answer are not printed; not stated in docs.
- Cost in USD: no field.

### 9. Mid-stream errors
Not stated in docs (pages read).

---

## 5. ZenMux (zenmux.ai)

Pages: https://docs.zenmux.ai/docs/api/openai/openai-list-models.html , https://docs.zenmux.ai/api/openai/create-chat-completion , https://docs.zenmux.ai/docs/api/platform/get-generation.html , https://docs.zenmux.ai/docs/guide/advanced/error-codes.html , https://docs.zenmux.ai/docs/api/anthropic/anthropic-list-models.html

### 1. Models list endpoint
- `GET https://zenmux.ai/api/v1/models`. The doc says "This endpoint does not require any request parameters." The doc curl is `curl https://zenmux.ai/api/v1/models` with no auth header, so it appears to work with no key. The page does not say so in words. Pagination: not stated in docs (no params, no cursor field).
- Also: `GET https://zenmux.ai/api/anthropic/v1/models` (Anthropic-style list) and a Vertex-style list (`google-list-models` page).

### 2. Model entry shape
Doc example (fields from the page; the example is cut into pieces in the docs, joined here):
```
{ "data": [ {
  "id": "anthropic/claude-sonnet-4.5", "object": "model",
  "display_name": "Anthropic: Claude Sonnet 4.5",
  "created": 1759196009, "owned_by": "anthropic",
  "input_modalities": ["text","image","file"], "output_modalities": ["text"],
  "capabilities": { "reasoning": true },
  "context_length": 200000,
  "pricings": {
    "completion": [ { "value": 15, "unit": "perMTokens", "currency": "USD",
        "conditions": { "prompt_tokens": { "unit": "kTokens", "gte": 0, "lt": 200 } } },
      { "value": 22.5, "unit": "perMTokens", "currency": "USD",
        "conditions": { "prompt_tokens": { "unit": "kTokens", "gte": 200 } } } ],
    "input_cache_read": [ { "value": 0.3, "unit": "perMTokens", "currency": "USD", "conditions": {...} }, ... ],
    "input_cache_write_5_min": [ ... ], "input_cache_write_1_h": [ ... ]
  } } ] }
```
(The shown example has `completion` and cache prices; `prompt` is a documented key in the same object.)
- Model id: `id` (format `<provider>/<model_name>`). Display name: `display_name`. Context window: `context_length` (integer, tokens). Modalities: `input_modalities`, `output_modalities` (values `text`, `image`, `video`, `audio`, `file`). Reasoning: `capabilities.reasoning` (boolean).
- Prices: each key of `pricings` is an ARRAY of tiers: `pricings.prompt` (input), `pricings.completion` (output), `pricings.input_cache_read`, `pricings.input_cache_write_5_min`, `pricings.input_cache_write_1_h`, `pricings.input_cache_write`, plus optional `web_search`, `internal_reasoning`, `video`, `image`, `audio`, `audio_and_video`.
- Tier object: `value` (JSON number, "discounted effective price"), `unit` (`"perMTokens"` = per 1M tokens, or a time-based unit; the page lists the possible values partly), `currency` ("USD"), `conditions.prompt_tokens` / `conditions.completion_tokens` with `unit: "kTokens"` (1000 tokens) and bounds `gte`, `gt`, `lte`, `lt` (null = no bound). A gateway must pick the tier whose condition matches the prompt size.

### 3. Free / router
Free: "Free services show as 0" in `value`. No separate flag. Router/auto pseudo-model: not stated in the list page. A `provider` request object (routing and failover across providers) exists on chat, and the home page links "model-routing" guide; not read in detail.

### 4. Chat endpoint
`POST https://zenmux.ai/api/v1/chat/completions`, header `Authorization: Bearer <ZENMUX_API_KEY>`. OpenAI-compatible. Base URL: `https://zenmux.ai/api/v1`. Model id is `<provider>/<model_name>`, e.g. `openai/gpt-5`. Source: https://docs.zenmux.ai/api/openai/create-chat-completion. Anthropic-style chat is also offered (`/api/anthropic`, create-messages page). Extra request fields: `provider` (routing/failover), `stream_options`.

### 5. Output limit field
`max_completion_tokens` ("including reasoning"). `max_tokens`: table row says "Not supported ... Deprecated; replaced by max_completion_tokens". Source: chat page.

### 6. Usage reporting
- Non-streamed `usage`: `prompt_tokens`, `completion_tokens`, `total_tokens`, `prompt_tokens_details.cached_tokens` (also `audio_tokens`), `completion_tokens_details.reasoning_tokens` (also `audio_tokens`, `accepted_prediction_tokens`, `rejected_prediction_tokens`).
- Streamed: send `stream_options: {"include_usage": true}`. Quote: "When `stream_options: {"include_usage": true}` is set, the final chunk includes the `usage` object; its structure is the same as the non-streaming response." The final chunk "may have an empty `choices` array". Also a ZenMux extension `delta.reasoning`.
- Cost in USD in the chat answer: no. Quote from the Get Generation page: "Billing data (cost-related fields such as `usage`, `ratingResponses`, etc.) is not currently returned synchronously with the request. After the request completes, you must query it via this endpoint 3-5 minutes later." Endpoint: `GET https://zenmux.ai/api/v1/management/generation?id=<generation_id>`, header `Authorization: Bearer <ZENMUX_API_KEY>`. Field: `usage` (number), described as "Credits consumed by this inference". (https://docs.zenmux.ai/docs/api/platform/get-generation.html)

### 9. Mid-stream errors
Not stated in docs (the streaming guide and error-codes page do not show an in-stream error event). The plain HTTP error body is `{"error":{"code":"429","type":"rate_limit","message":"Rate limit exceeded"}}` with `code` as a string (https://docs.zenmux.ai/docs/guide/advanced/error-codes.html). Streaming guide also says a client-cancelled stream is still billed.

---

## Summary table

| Provider | Models endpoint | Has prices (yes/no) | OpenAI-compatible chat (yes/no, base URL) |
|---|---|---|---|
| OpenRouter | `GET https://openrouter.ai/api/v1/models` (key optional; offset/limit paging) | yes, `pricing.*` strings, USD per token; `-1` for routers, `0` for `:free` | yes, `https://openrouter.ai/api/v1` |
| OpenAI | `GET https://api.openai.com/v1/models` (key needed; no paging stated) | no | yes (native), `https://api.openai.com/v1` |
| Anthropic | `GET https://api.anthropic.com/v1/models` (key needed; cursor paging `after_id`, `has_more`) | no | partly: official beta-style layer, `https://api.anthropic.com/v1/` (not for production use per docs; no cache usage; native body is Messages API) |
| Google AI Studio | `GET https://generativelanguage.googleapis.com/v1beta/models` (key needed; `pageToken`) | no (prices only on the pricing web page) | yes (beta), `https://generativelanguage.googleapis.com/v1beta/openai/` |
| ZenMux | `GET https://zenmux.ai/api/v1/models` (no key shown in docs example; no paging stated) | yes, `pricings.*` arrays of tiers, `perMTokens` USD (numbers) | yes, `https://zenmux.ai/api/v1` |
