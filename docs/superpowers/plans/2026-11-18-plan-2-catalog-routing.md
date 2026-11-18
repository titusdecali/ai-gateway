# AI Gateway Plan 2: Catalog, Routing, Fallback

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The gateway fills its own model catalog from each provider, scores every model, routes each tier by admin settings, falls back to the next model when a provider fails, and answers `GET /v1/models` and `GET /v1/tiers`.

**Architecture:** Model choice moves out of `pipeline.ts` into `routing.ts`. `handleCall` tries up to three candidates in order. Catalog data comes from one small "source" file per provider, merged by `syncCatalog()`. Admin choices (thresholds, pins, fallback lists, auto-approve, score feed) live in two new tables, `tier_settings` and `settings`. Stream handling is rewritten to work line by line, so provider error text never reaches the caller and a stalled stream is cut.

**Tech Stack:** Same as Plan 1. No new dependency.

**Spec:** `docs/superpowers/specs/2026-11-18-ai-gateway-design.md` and `docs/superpowers/specs/original-brief.md` (section 4). Read both, then `docs/superpowers/plans/2026-11-18-plan-1-notes.md` ("Must fix in Plan 2"), then the two research files in `docs/superpowers/research/`.

## Global Constraints

- Git: every command is `git -C /Users/lotus/Documents/github/ai-gateway ...`. No force push. Work on branch `plan-2-catalog-routing`. Commit messages start with `ADDS:`, `FIXES:`, `REMOVES:`, `UPDATES:`, or `REFACTOR:`. No names, emails, or AI credit lines in commits.
- No new environment variable. Every setting in this plan is a named constant with a reason comment, or a row in `settings` or `tier_settings`.
- Tests never use a live provider key and never call the network. Provider calls go through an injected `fetch`.
- No provider key value is ever returned by an API, written to a log row, written to a `settings` row, or printed. Error text from a provider is scrubbed of the key before it is stored.
- Provider error text is never sent to a caller. This now includes text inside a stream.
- Times are integers in milliseconds. JSON columns are text. True/false columns are 0/1. Prices are USD per 1,000,000 tokens.
- Migrations: add `0002_routing`. Never edit `0001_core`. Use only `INTEGER`, `TEXT`, `REAL`.
- Every test that uses the database goes through `makeTestDb()`, so it also runs on Postgres. Before the final commit of each task that touches the database, run the tests once with `TEST_DATABASE_URL` set (command in the Plan 1 notes).
- Type check only this package: `pnpm --filter @ai-gateway/gateway typecheck`.
- Comments and docs: plain technical English, short sentences, no metaphors.
- This build reads and changes nothing outside `/Users/lotus/Documents/github/ai-gateway`.
- Provider field names in this plan come from `docs/superpowers/research/2026-11-18-provider-apis.md`. Where that file says "not stated in docs", the plan names the choice it made. Do not invent other field names.

## Choices made in this plan

Each line: the choice, the reason, the cost if it is wrong. They go into `DECISIONS.md` in Plan 7.

1. **Anthropic gets a native Messages adapter that supports text only.** Tools, images, and `response_format` return a 400 `provider_error` from the adapter. Reason: Anthropic's own docs say its OpenAI-compatible endpoint is not for production and reports no cached tokens. Cost: callers who need tools on Claude models use an OpenRouter or ZenMux model until a later plan adds them.
2. **`temperature` is never sent to Anthropic.** Reason: API version `2026-10-21` returns 400 for it on every model. Cost: none on that version.
3. **OpenAI, Anthropic, and Google list no prices.** A model from those providers gets its price from OpenRouter's public model list when the id matches exactly (`openai/gpt-5` equals catalog id `openai/gpt-5`). With no match the model is stored with `price_source = 'none'` and is never routed until an admin sets a price. Reason: a model with a made-up price would corrupt `cheapest` and every cost number. Cost: Anthropic's ids use a different format than OpenRouter's, so Anthropic models need admin prices.
4. **ZenMux prices come in tiers by prompt size. The catalog stores the lowest tier only.** Cost: a call with a prompt over the tier limit (200K tokens in the docs example) is logged at a cost that is too low.
5. **The score feed is off by default.** When an admin turns it on, quality comes from OpenRouter's `/benchmarks` endpoint, which relays Artificial Analysis numbers. Reason: Artificial Analysis terms restrict use in products that give "model/provider selection guidance", so each admin decides. No Artificial Analysis data ships in the repo. Cost: with the feed off, every score is an estimate from price until an admin edits it.
6. **Speed has no feed.** It is an estimate from price, or an admin value. Reason: OpenRouter's speed numbers need one request per model and their rate limit is not documented. Cost: `fast-cheap` and `fast-smart` depend on estimates until an admin edits speeds.
7. **Quality and speed each have their own source column.** Reason: the brief says to show the source of every score, and the feed fills quality only.
8. **A timeout counts as a failure that falls back,** as the brief says. The caller's `request_id` stays used when any attempt timed out or returned an unusable 200 answer, because that provider may have billed.
9. **OpenRouter's reported cost is used as is, except for bring-your-own-key calls.** For those, cost is `usage.cost` plus `cost_details.upstream_inference_cost`. If that field is missing, cost is computed from catalog prices. Reason: the docs define `cost` as what OpenRouter charged and `upstream_inference_cost` as what the provider charged. This is a reading of two doc sentences, not a doc statement. Check it with one real bring-your-own-key call in Plan 7.
10. **Output limit field:** `max_completion_tokens` for OpenRouter, OpenAI, and ZenMux (all three mark `max_tokens` deprecated). `max_tokens` for Google, whose docs do not say. Check Google with a real key in Plan 7.
11. **Tier settings match a namespace by its exact name, then the global row `*`.** No prefix patterns. Reason: one lookup, no ordering rules to explain. Cost: a team with ten namespaces sets ten rows or uses the global one.
12. **Admin settings in this plan are functions, not HTTP endpoints.** Plan 5 adds the admin API and screens on top of them. The scheduled sync (every 6 hours) is wired in Plan 3's `runJobs()`. This plan adds a command to run it by hand.
13. **A stream that the provider closes early without an error event is logged as `ok`.** The gateway cannot tell it from a short answer. Tokens are whatever the provider sent.

## Review Focus

Inputs the spec implies but does not spell out. Each has a test in the task named.

1. A provider lists a model with price `-1` (OpenRouter's `openrouter/auto`). It must not enter the catalog, or `cheapest` would pick it. (Task 7)
2. A provider's model list call fails, or returns zero models. No model of that provider is retired. (Task 9)
3. A provider sends an error event in the middle of a stream. The caller gets a fixed safe error event, the log row says `failed`, and the provider's text is only in the log. (Task 3, Task 5)
4. An admin pins a paid model on the `free` tier. The pin is ignored for that tier. (Task 4)
5. The first model fails with 500, the second times out, the third answers. The caller gets the third answer, the log has three attempts, and the `request_id` is used up. (Task 5)

## File map

```
packages/gateway/
  src/
    db/migrations.ts             + 0002_routing
    db/types.ts                  + new columns, TierSettingRow, SettingRow
    settings.ts                  NEW  typed get/set over the settings table
    routing.ts                   NEW  usableKeys(), usableModels(), tierPlan(), routeFor()
    pipeline.ts                  fallback loop, stream end states
    logs.ts                      attempt_count
    cost.ts                      readUsage takes a cost reader; openRouterCost()
    providers/types.ts           timeouts, StreamEnd
    providers/http.ts            NEW  timedFetch(), readBody(), networkError()
    providers/sse.ts             REWRITE  pipeSSE(), openAIStreamReader()
    providers/openai-compatible.ts   per-provider settings
    providers/anthropic.ts       NEW  native Messages adapter
    providers/index.ts           + zenmux, google, anthropic
    catalog/sources/types.ts     NEW  SourceModel, CatalogSource
    catalog/sources/{openrouter,zenmux,openai,anthropic,google}.ts   NEW
    catalog/sources/index.ts     NEW  SOURCES
    catalog/scores.ts            NEW  estimateScores(), openRouterBenchmarks feed
    catalog/sync.ts              NEW  syncCatalog()
    catalog/admin.ts             NEW  functions an admin screen will call
    discovery.ts                 NEW  listModels(), listTiers()
    app.ts                       + GET /v1/models, GET /v1/tiers
  scripts/sync-catalog.ts        NEW  run one sync by hand
  scripts/fake-provider.ts       + /v1/models, failing model names
  test/fixtures/                 + one models-list fixture per provider, anthropic answers
```

---

### Task 1: Migration 0002 and the settings store

**Files:**
- Modify: `src/db/migrations.ts`, `src/db/types.ts`, `src/logs.ts`, `test/helpers.ts`, `test/db.test.ts`
- Create: `src/settings.ts`, `test/settings.test.ts`

**Interfaces:**
- Produces: `getSetting(db, key)`, `setSetting(db, key, value, now)`, `SettingValues`, `SETTING_DEFAULTS`, `SyncReport`; row types `TierSettingRow`, `SettingRow`; `CatalogModelRow.quality_source`, `.speed_source`, `.price_source`; `CallLogRow.attempt_count`.

- [ ] **Step 1: Write the failing tests**

`test/settings.test.ts`:

```ts
import { expect, test } from 'vitest'
import { getSetting, setSetting, SETTING_DEFAULTS } from '../src/settings'
import { makeTestDb } from './helpers'

test('a setting that was never saved returns its default', async () => {
  const db = await makeTestDb()
  expect(await getSetting(db, 'tiers.thresholds')).toEqual(SETTING_DEFAULTS['tiers.thresholds'])
  expect(await getSetting(db, 'scores.feed')).toBe('off')
  expect(await getSetting(db, 'catalog.last_sync')).toBeNull()
})

test('a saved setting is returned, and a second save replaces it', async () => {
  const db = await makeTestDb()
  await setSetting(db, 'catalog.auto_approve', { openrouter: true }, 1)
  await setSetting(db, 'catalog.auto_approve', { openai: true }, 2)
  expect(await getSetting(db, 'catalog.auto_approve')).toEqual({ openai: true })
  const rows = await db.selectFrom('settings').selectAll().execute()
  expect(rows).toEqual([{ key: 'catalog.auto_approve', value: '{"openai":true}', updated_at: 2 }])
})

test('a stored value that is not JSON returns the default', async () => {
  const db = await makeTestDb()
  await db.insertInto('settings').values({ key: 'scores.feed', value: '{broken', updated_at: 1 }).execute()
  expect(await getSetting(db, 'scores.feed')).toBe('off')
})
```

Add to `test/db.test.ts`:

```ts
test('migration 0002 adds the routing tables and columns', async () => {
  const db = await makeTestDb()
  await db.insertInto('tier_settings').values({ namespace: '*', tier: 'cheapest', pinned_model: null, fallback_models: null, updated_at: 1 }).execute()
  await db.insertInto('catalog_models').values(model('openrouter/a/b')).execute()
  const m = await db.selectFrom('catalog_models').select(['quality_source', 'speed_source', 'price_source']).executeTakeFirstOrThrow()
  expect(m).toEqual({ quality_source: 'estimated', speed_source: 'estimated', price_source: 'provider' })
})
```

- [ ] **Step 2: Run them. Expect failures** ("Cannot find module '../src/settings'", no table `tier_settings`).

Run: `pnpm --filter @ai-gateway/gateway exec vitest run test/settings.test.ts test/db.test.ts`

- [ ] **Step 3: Add the migration**

Append to `MIGRATIONS` in `src/db/migrations.ts`:

```ts
  {
    id: '0002_routing',
    statements: [
      // Quality and speed each have their own source, because a feed can fill one and not the other.
      `ALTER TABLE catalog_models RENAME COLUMN score_source TO quality_source`,
      `ALTER TABLE catalog_models ADD COLUMN speed_source TEXT NOT NULL DEFAULT 'estimated'`,
      `UPDATE catalog_models SET speed_source = quality_source`,
      // 'none' means no price is known. Such a model is never routed.
      `ALTER TABLE catalog_models ADD COLUMN price_source TEXT NOT NULL DEFAULT 'provider'`,
      `ALTER TABLE call_logs ADD COLUMN attempt_count INTEGER NOT NULL DEFAULT 0`,
      `CREATE TABLE tier_settings (
        namespace TEXT NOT NULL, tier TEXT NOT NULL,
        pinned_model TEXT, fallback_models TEXT, updated_at INTEGER NOT NULL,
        PRIMARY KEY (namespace, tier))`,
      `CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)`,
    ],
  },
```

- [ ] **Step 4: Update the types**

In `src/db/types.ts`:

```ts
export type ScoreSource = 'admin' | 'feed' | 'estimated'
export type PriceSource = 'provider' | 'openrouter' | 'admin' | 'none'
```

In `CatalogModelRow` replace `score_source: ...` with:

```ts
  quality_source: ScoreSource; speed_source: ScoreSource
  price_source: PriceSource
```

Add `attempt_count: number` to `CallLogRow` after `attempts`. Add:

```ts
export interface TierSettingRow {
  namespace: string           // a namespace name, or '*' for every namespace
  tier: string
  pinned_model: string | null
  fallback_models: string | null   // JSON array of catalog ids, in order
  updated_at: number
}
export interface SettingRow { key: string; value: string; updated_at: number }
```

Add `tier_settings: TierSettingRow` and `settings: SettingRow` to `DB`.

In `src/logs.ts`: change the `LogDraft` omit list to `'latency_ms' | 'attempts' | 'attempt_count' | 'metadata'`, and in `writeLog` add `attempt_count: draft.attempts.length`.

In `test/helpers.ts`, in `model()`, replace `score_source: 'estimated'` with `quality_source: 'estimated', speed_source: 'estimated', price_source: 'provider'`.

- [ ] **Step 5: Write `src/settings.ts`**

```ts
import { DEFAULT_THRESHOLDS, type Thresholds } from './catalog/tiers'
import type { Db } from './db/types'

export interface SyncProviderReport { ok: boolean; added: number; updated: number; retired: number; error?: string }
export interface SyncReport {
  time: number
  providers: Record<string, SyncProviderReport>
  scoreFeed: { ok: boolean; matched: number; error?: string } | null
}

/** Every key the settings table may hold, with the type of its value. */
export interface SettingValues {
  'tiers.thresholds': Thresholds
  /** Provider id -> true when new models from it become active without an admin. */
  'catalog.auto_approve': Record<string, boolean>
  'scores.feed': 'off' | 'openrouter-benchmarks'
  'catalog.last_sync': SyncReport | null
}

export const SETTING_DEFAULTS: SettingValues = {
  'tiers.thresholds': DEFAULT_THRESHOLDS,
  'catalog.auto_approve': {},
  'scores.feed': 'off',
  'catalog.last_sync': null,
}

/** Returns the saved value, or the default when nothing is saved or the saved text is not JSON. */
export async function getSetting<K extends keyof SettingValues>(db: Db, key: K): Promise<SettingValues[K]> {
  const row = await db.selectFrom('settings').select('value').where('key', '=', key).executeTakeFirst()
  if (!row) return SETTING_DEFAULTS[key]
  try { return JSON.parse(row.value) as SettingValues[K] } catch { return SETTING_DEFAULTS[key] }
}

export async function setSetting<K extends keyof SettingValues>(db: Db, key: K, value: SettingValues[K], now: number): Promise<void> {
  const text = JSON.stringify(value)
  await db.insertInto('settings').values({ key, value: text, updated_at: now })
    .onConflict((oc) => oc.column('key').doUpdateSet({ value: text, updated_at: now }))
    .execute()
}
```

- [ ] **Step 6: Run all tests and the type check. Expect all pass.** Fix every place the type check names `score_source`.

Run: `pnpm --filter @ai-gateway/gateway test && pnpm --filter @ai-gateway/gateway typecheck`
Then once on Postgres (command in the Plan 1 notes).

- [ ] **Step 7: Commit**

`git -C /Users/lotus/Documents/github/ai-gateway add packages/gateway && git -C /Users/lotus/Documents/github/ai-gateway commit -m "ADDS: Routing tables, score and price source columns, settings store"`

---

### Task 2: Per-provider settings, ZenMux and Google

**Files:**
- Modify: `src/cost.ts`, `src/providers/openai-compatible.ts`, `src/providers/sse.ts`, `src/providers/index.ts`, `src/server.ts` (the dev fake provider call site), `test/cost.test.ts`, `test/providers.test.ts`

**Interfaces:**
- Produces: `readUsage(raw, reportedCost?)`, `openRouterCost(usage)`, `OpenAICompatibleConfig`, `PROVIDERS.zenmux`, `PROVIDERS.google`.

- [ ] **Step 1: Write the failing tests**

Add to `test/cost.test.ts`:

```ts
import { openRouterCost, readUsage } from '../src/cost'

test('readUsage reports no cost unless a cost reader is given', () => {
  expect(readUsage({ prompt_tokens: 1, completion_tokens: 1, cost: 0.5 }).reportedCostUsd).toBeNull()
  expect(readUsage({ prompt_tokens: 1, completion_tokens: 1, cost: 0.5 }, openRouterCost).reportedCostUsd).toBe(0.5)
})

test.each([
  [{ cost: 0.5 }, 0.5],
  [{ cost: 0.5, is_byok: false }, 0.5],
  [{ cost: 0.01, is_byok: true, cost_details: { upstream_inference_cost: 0.2 } }, 0.21],
  [{ cost: 0.01, is_byok: true }, null],                       // provider's share unknown: compute from catalog prices
  [{ cost: 0.01, is_byok: true, cost_details: { upstream_inference_cost: -1 } }, null],
  [{ cost: -1 }, null],
  [{ cost: '0.5' }, null],
  [{}, null],
])('openRouterCost(%j) is %j', (usage, expected) => {
  const got = openRouterCost(usage as Record<string, unknown>)
  if (expected === null) expect(got).toBeNull()
  else expect(got).toBeCloseTo(expected, 10)
})
```

Add to `test/providers.test.ts` (use the file's existing way of capturing the request body sent to the fake `fetch`):

| Case | Adapter | Request | Expect in the sent body |
|---|---|---|---|
| a | `PROVIDERS.openrouter` | `maxOutputTokens: 50`, `stream: true` | `max_completion_tokens: 50`, no `max_tokens`, no `stream_options` |
| b | `PROVIDERS.openai` | `maxOutputTokens: 50`, `stream: true` | `max_completion_tokens: 50`, `stream_options: { include_usage: true }` |
| c | `PROVIDERS.zenmux` | `maxOutputTokens: 50`, `stream: false` | URL `https://zenmux.ai/api/v1/chat/completions`, `max_completion_tokens: 50`, no `stream_options` |
| d | `PROVIDERS.google` | `maxOutputTokens: 50`, `stream: false` | URL `https://generativelanguage.googleapis.com/v1beta/openai/chat/completions`, `max_tokens: 50` |
| e | `PROVIDERS.openai` | answer usage has `cost: 9` | `result.usage.reportedCostUsd` is `null` |
| f | `PROVIDERS.openrouter` | answer usage has `cost: 0.00021` | `result.usage.reportedCostUsd` is `0.00021` |

- [ ] **Step 2: Run them. Expect failures.**

- [ ] **Step 3: Change `src/cost.ts`**

Replace `readUsage` and add `openRouterCost`:

```ts
const cost = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null)

/**
 * Reads the OpenAI-format `usage` object. `reportedCost` reads a cost in USD from the same object.
 * Most providers report none, so the default returns null and the cost is computed from catalog prices.
 */
export function readUsage(raw: unknown, reportedCost: (usage: Record<string, unknown>) => number | null = () => null): Usage {
  const u = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
  const details = (typeof u.prompt_tokens_details === 'object' && u.prompt_tokens_details !== null ? u.prompt_tokens_details : {}) as Record<string, unknown>
  return {
    inputTokens: num(u.prompt_tokens),
    outputTokens: num(u.completion_tokens),
    cachedTokens: num(details.cached_tokens),
    reportedCostUsd: reportedCost(u),
  }
}

/**
 * OpenRouter's `usage.cost` is what OpenRouter charged the account. With a bring-your-own-key call
 * (`is_byok`), the upstream provider bills its own key, and that amount is in
 * `cost_details.upstream_inference_cost`. The full cost is the sum. When the upstream amount is
 * missing, this returns null and the cost is computed from catalog prices.
 */
export function openRouterCost(u: Record<string, unknown>): number | null {
  const charged = cost(u.cost)
  if (charged === null) return null
  if (u.is_byok !== true) return charged
  const details = (typeof u.cost_details === 'object' && u.cost_details !== null ? u.cost_details : {}) as Record<string, unknown>
  const upstream = cost(details.upstream_inference_cost)
  return upstream === null ? null : charged + upstream
}
```

- [ ] **Step 4: Change `src/providers/openai-compatible.ts`**

```ts
export interface OpenAICompatibleConfig {
  id: string
  baseUrl: string
  /** Name of the output limit field this provider accepts. */
  maxTokensField: 'max_tokens' | 'max_completion_tokens'
  /** Send `stream_options.include_usage` on streamed calls. Needed where usage is not sent by default. */
  streamUsageOption: boolean
  /** Reads a cost in USD from the usage object. Leave out when the provider reports none. */
  reportedCost?: (usage: Record<string, unknown>) => number | null
}
```

`openAICompatible(cfg: OpenAICompatibleConfig)`. In `call`:

```ts
      if (req.maxOutputTokens !== null) body[cfg.maxTokensField] = req.maxOutputTokens
      if (req.temperature !== null) body.temperature = req.temperature
      if (req.stream && cfg.streamUsageOption) body.stream_options = { include_usage: true }
```

Use `readUsage(json.usage, cfg.reportedCost)` for the JSON answer. Give `tapSSE` a second parameter `reportedCost` and pass it to its `readUsage` call (Task 3 replaces `tapSSE`).

- [ ] **Step 5: Change `src/providers/index.ts`**

```ts
import { openRouterCost } from '../cost'
import { openAICompatible } from './openai-compatible'
import type { ProviderAdapter } from './types'

// Field choices come from each provider's docs, read 2026-11-18. See docs/superpowers/research/2026-11-18-provider-apis.md.
export const PROVIDERS: Record<string, ProviderAdapter> = {
  // OpenRouter sends usage in every stream. Its docs say stream_options has no effect.
  openrouter: openAICompatible({ id: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1', maxTokensField: 'max_completion_tokens', streamUsageOption: false, reportedCost: openRouterCost }),
  openai: openAICompatible({ id: 'openai', baseUrl: 'https://api.openai.com/v1', maxTokensField: 'max_completion_tokens', streamUsageOption: true }),
  // ZenMux returns no cost with the answer. Its docs say cost is ready 3 to 5 minutes later, so cost is computed.
  zenmux: openAICompatible({ id: 'zenmux', baseUrl: 'https://zenmux.ai/api/v1', maxTokensField: 'max_completion_tokens', streamUsageOption: true }),
  // Google's docs do not say which output limit field its OpenAI-format endpoint accepts. max_tokens is the older name.
  google: openAICompatible({ id: 'google', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', maxTokensField: 'max_tokens', streamUsageOption: true }),
}
```

In `src/server.ts`, the dev fake provider is built with `openAICompatible({ id, baseUrl })`. Add `maxTokensField: 'max_completion_tokens', streamUsageOption: false, reportedCost: openRouterCost` there.

- [ ] **Step 6: Run all tests and the type check. Expect all pass.** Plan 1 tests that read a reported cost through `readUsage(x)` now pass `openRouterCost` as the second argument. Plan 1 tests that expect `max_tokens` in a body sent to OpenRouter now expect `max_completion_tokens`.

- [ ] **Step 7: Commit**

`git -C /Users/lotus/Documents/github/ai-gateway add packages/gateway && git -C /Users/lotus/Documents/github/ai-gateway commit -m "ADDS: Per-provider request settings, ZenMux and Google adapters"`

---

### Task 3: Stream handling by line, safe stream errors, timeouts

**Files:**
- Create: `src/providers/http.ts`, `test/sse.test.ts`
- Rewrite: `src/providers/sse.ts`
- Modify: `src/providers/types.ts`, `src/providers/openai-compatible.ts`, `src/pipeline.ts` (only the `call` arguments and the stream `done` handler, so the package still builds), `test/providers.test.ts`, `test/helpers.ts`

**Interfaces:**
- Produces:
  - `ProviderRequest.timeouts: { totalMs: number; firstByteMs: number; idleMs: number }` (replaces `timeoutMs`)
  - `StreamEnd = { usage: Usage; end: 'complete' | 'client_gone' | 'upstream_failed'; detail?: string }`; `ProviderResult` stream variant `done: Promise<StreamEnd>`
  - `pipeSSE(body, { idleTimeoutMs, onLine, usage })`, `LineResult = { out: string } | { error: string }`, `openAIStreamReader(reportedCost?)`, `SAFE_STREAM_ERROR`
  - `timedFetch(fetchFn, url, init, ms)`, `readBody(res)`, `networkError(e)`, `ERROR_DETAIL_MAX`, `UNUSABLE_ANSWER_STATUS`

- [ ] **Step 1: Write the failing tests** in `test/sse.test.ts`

```ts
import { expect, test } from 'vitest'
import { openRouterCost } from '../src/cost'
import { openAIStreamReader, pipeSSE, SAFE_STREAM_ERROR } from '../src/providers/sse'

const enc = new TextEncoder()
/** A source stream that sends each part as its own chunk. `hang` keeps it open after the last part. */
function source(parts: string[], opts: { hang?: boolean; failWith?: Error } = {}) {
  let i = 0
  let cancelled = false
  const stream = new ReadableStream<Uint8Array>({
    pull(c) {
      if (i < parts.length) { c.enqueue(enc.encode(parts[i++]!)); return }
      if (opts.failWith) { c.error(opts.failWith); return }
      if (!opts.hang) c.close()
      else return new Promise<void>(() => {})
    },
    cancel() { cancelled = true },
  })
  return { stream, wasCancelled: () => cancelled }
}
const run = (parts: string[], opts: Parameters<typeof source>[1] = {}, idleTimeoutMs = 5_000) => {
  const src = source(parts, opts)
  const reader = openAIStreamReader(openRouterCost)
  const piped = pipeSSE(src.stream, { idleTimeoutMs, onLine: reader.onLine, usage: reader.usage })
  return { ...piped, src }
}
const text = async (s: ReadableStream<Uint8Array>) => new Response(s).text()

test('a normal stream passes through and usage is read', async () => {
  const { stream, done } = run(['data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n', 'data: {"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":1,"cost":0.002}}\n\ndata: [DONE]\n\n'])
  expect(await text(stream)).toBe('data: {"choices":[{"delta":{"content":"Hi"}}]}\n\ndata: {"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":1,"cost":0.002}}\n\ndata: [DONE]\n\n')
  expect(await done).toEqual({ usage: { inputTokens: 3, outputTokens: 1, cachedTokens: 0, reportedCostUsd: 0.002 }, end: 'complete' })
})

test('a line split across chunks, CRLF line ends, and a last line with no newline are all read', async () => {
  const { stream, done } = run(['data: {"choices":[{"delta":{"con', 'tent":"Hi"}}]}\r', '\n\r\n', ': OPENROUTER PROCESSING\r\n\r\n', 'data: {"usage":{"prompt_tokens":7,"completion_tokens":2}}'])
  expect(await text(stream)).toBe('data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n: OPENROUTER PROCESSING\n\ndata: {"usage":{"prompt_tokens":7,"completion_tokens":2}}\n')
  expect((await done).usage).toMatchObject({ inputTokens: 7, outputTokens: 2 })
})

test('bare CR line ends are read', async () => {
  const { stream, done } = run(['data: {"usage":{"prompt_tokens":4,"completion_tokens":4}}\r\rdata: [DONE]\r\r'])
  await text(stream)
  expect((await done).usage).toMatchObject({ inputTokens: 4, outputTokens: 4 })
})

test('an error event in the stream is replaced by the safe error and the provider text is kept for the log', async () => {
  const { stream, done, src } = run(['data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n', 'data: {"error":{"code":502,"message":"upstream secret detail"},"choices":[{"finish_reason":"error"}]}\n\n', 'data: never sent\n\n'])
  const out = await text(stream)
  expect(out).toBe('data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n' + SAFE_STREAM_ERROR)
  expect(out).not.toContain('upstream secret detail')
  const end = await done
  expect(end.end).toBe('upstream_failed')
  expect(end.detail).toContain('upstream secret detail')
  expect(src.wasCancelled()).toBe(true)
})

test('a provider that stops sending is cut after the idle limit', async () => {
  const { stream, done } = run(['data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n'], { hang: true }, 30)
  expect(await text(stream)).toBe('data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n' + SAFE_STREAM_ERROR)
  expect(await done).toMatchObject({ end: 'upstream_failed', detail: 'no data from the provider for 30 ms' })
})

test('a connection error mid-stream ends the stream with the safe error', async () => {
  const { stream, done } = run(['data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n'], { failWith: new Error('socket hang up') })
  expect(await text(stream)).toContain(SAFE_STREAM_ERROR)
  expect(await done).toMatchObject({ end: 'upstream_failed', detail: 'Error: socket hang up' })
})

test('a caller that stops reading is recorded as client_gone and the provider stream is cancelled', async () => {
  const { stream, done, src } = run(['data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n'], { hang: true })
  const r = stream.getReader()
  await r.read()
  await r.cancel()
  expect((await done).end).toBe('client_gone')
  expect(src.wasCancelled()).toBe(true)
})

test('a line longer than the limit ends the stream as upstream_failed', async () => {
  const { stream, done } = run(['data: ' + 'x'.repeat(9 * 1024 * 1024)], { hang: true })
  expect(await text(stream)).toBe(SAFE_STREAM_ERROR)
  expect((await done).end).toBe('upstream_failed')
})

test('many lines that produce no output do not stall the reader', async () => {
  const reader = openAIStreamReader()
  const src = source(['a\n', 'b\n', 'c\n', 'data: [DONE]\n\n'])
  const piped = pipeSSE(src.stream, { idleTimeoutMs: 5_000, usage: reader.usage, onLine: (l) => (l.startsWith('data:') ? { out: l + '\n' } : { out: '' }) })
  expect(await text(piped.stream)).toBe('data: [DONE]\n')
})
```

- [ ] **Step 2: Run it. Expect failure** ("pipeSSE is not exported").

- [ ] **Step 3: Change `src/providers/types.ts`**

Replace `timeoutMs: number` in `ProviderRequest` with:

```ts
  timeouts: {
    /** Non-streamed call: the longest wait for the whole answer. */
    totalMs: number
    /** Streamed call: the longest wait for the provider to start answering. */
    firstByteMs: number
    /** Streamed call: the longest gap between two chunks. */
    idleMs: number
  }
```

Add, and use it in the stream variant of `ProviderResult` (`done: Promise<StreamEnd>`):

```ts
/**
 * How a stream ended. `complete`: the provider closed it. `client_gone`: the caller stopped reading.
 * `upstream_failed`: the provider sent an error, stalled, or the connection broke. `detail` is the
 * provider's own text. It goes to the log row only.
 */
export interface StreamEnd { usage: Usage; end: 'complete' | 'client_gone' | 'upstream_failed'; detail?: string }
```

- [ ] **Step 4: Write `src/providers/http.ts`**

Move `ERROR_DETAIL_MAX`, `UNUSABLE_ANSWER_STATUS`, and `networkError` here from `openai-compatible.ts`, exported, with their comments. Add:

```ts
import { ProviderError } from './types'

/**
 * Calls fetch with a time limit. `stop()` ends the limit. The caller runs `stop()` once the body has
 * been read (non-streamed) or once the headers have arrived (streamed, where the idle limit takes over).
 * Until then the limit also covers reading the body.
 */
export async function timedFetch(fetchFn: typeof fetch, url: string, init: RequestInit, ms: number): Promise<{ res: Response; stop: () => void }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new DOMException(`no answer within ${ms} ms`, 'TimeoutError')), ms)
  const stop = () => clearTimeout(timer)
  try {
    return { res: await fetchFn(url, { ...init, signal: controller.signal }), stop }
  } catch (e) {
    stop()
    throw networkError(e)
  }
}

/** Reads the whole body as text. A failed or timed-out read becomes a status-0 ProviderError. */
export async function readBody(res: Response): Promise<string> {
  try { return await res.text() } catch (e) { throw networkError(e) }
}
```

- [ ] **Step 5: Rewrite `src/providers/sse.ts`**

```ts
import { readUsage, type Usage } from '../cost'
import { ERROR_DETAIL_MAX } from './http'
import type { StreamEnd } from './types'

/** What a line handler returns: text to send to the caller ('' sends nothing), or an error that ends the stream. */
export type LineResult = { out: string } | { error: string }

export interface PipeOptions {
  idleTimeoutMs: number
  /** Called once per line, without its line end. */
  onLine: (line: string) => LineResult
  /** Called once, when the stream ends, for the token counts seen so far. */
  usage: () => Usage
}

/** Sent to the caller in place of any provider error. Provider error text can hold request details. */
export const SAFE_STREAM_ERROR =
  'data: {"error":{"code":"provider_error","message":"The provider failed during the stream."}}\n\ndata: [DONE]\n\n'

// One line of a stream holds one event. 8 MB allows an inline image in one event and stops a
// provider that never sends a line end from filling memory.
const MAX_LINE_CHARS = 8 * 1024 * 1024

const LINE_END = /\r\n|\n|\r/

const describe = (e: unknown) => (e instanceof Error ? `${e.name}: ${e.message}` : 'stream read failed')

/**
 * Reads a server-sent-event stream line by line and writes what `onLine` returns.
 * Line ends are written as "\n". `done` resolves exactly once, when the stream ends for any reason.
 */
export function pipeSSE(body: ReadableStream<Uint8Array>, o: PipeOptions): { stream: ReadableStream<Uint8Array>; done: Promise<StreamEnd> } {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  const encoder = new TextEncoder()
  let buffer = ''
  let settled = false
  let idleHit = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let finish!: (v: StreamEnd) => void
  const done = new Promise<StreamEnd>((r) => { finish = r })

  const settle = (end: StreamEnd['end'], detail?: string) => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    finish(detail === undefined ? { usage: o.usage(), end } : { usage: o.usage(), end, detail: detail.slice(0, ERROR_DETAIL_MAX) })
  }
  const armIdle = () => {
    clearTimeout(timer)
    // Cancelling the reader makes the pending read() return, and pull() then sees idleHit.
    timer = setTimeout(() => { idleHit = true; reader.cancel('idle').catch(() => {}) }, o.idleTimeoutMs)
  }
  const failUpstream = (c: ReadableStreamDefaultController<Uint8Array>, detail: string) => {
    c.enqueue(encoder.encode(SAFE_STREAM_ERROR))
    c.close()
    settle('upstream_failed', detail)
    reader.cancel('upstream failed').catch(() => {})
  }

  /** Runs complete lines through onLine. 'ended' means an error closed the stream. */
  const feed = (c: ReadableStreamDefaultController<Uint8Array>, text: string, flush: boolean): 'emitted' | 'nothing' | 'ended' => {
    buffer += text
    let out = ''
    for (;;) {
      const m = LINE_END.exec(buffer)
      let line: string
      // A "\r" at the very end may be the first half of "\r\n". Wait for the next chunk.
      if (m && !(m[0] === '\r' && m.index === buffer.length - 1 && !flush)) {
        line = buffer.slice(0, m.index)
        buffer = buffer.slice(m.index + m[0].length)
      } else if (flush && buffer !== '') {
        line = buffer
        buffer = ''
      } else break
      const r = o.onLine(line)
      if ('error' in r) {
        if (out !== '') c.enqueue(encoder.encode(out))
        failUpstream(c, r.error)
        return 'ended'
      }
      out += r.out
    }
    if (buffer.length > MAX_LINE_CHARS) {
      if (out !== '') c.enqueue(encoder.encode(out))
      failUpstream(c, 'a stream line was longer than the limit')
      return 'ended'
    }
    if (out === '') return 'nothing'
    c.enqueue(encoder.encode(out))
    return 'emitted'
  }

  const stream = new ReadableStream<Uint8Array>({
    async pull(c) {
      // A pull must write something or close the stream. A pull that does neither is not called again.
      for (;;) {
        let chunk: ReadableStreamReadResult<Uint8Array>
        // The idle limit runs only while the gateway waits for the provider. A caller that reads
        // slowly does not trip it.
        armIdle()
        try {
          chunk = await reader.read()
        } catch (e) {
          clearTimeout(timer)
          if (!settled) failUpstream(c, describe(e))
          return
        }
        clearTimeout(timer)
        if (settled) return // cancel() ran while this read was waiting
        if (chunk.done) {
          if (idleHit) { failUpstream(c, `no data from the provider for ${o.idleTimeoutMs} ms`); return }
          if (feed(c, decoder.decode(), true) === 'ended') return
          c.close()
          settle('complete')
          return
        }
        if (feed(c, decoder.decode(chunk.value, { stream: true }), false) !== 'nothing') return
      }
    },
    async cancel(reason) {
      settle('client_gone')
      await reader.cancel(reason).catch(() => {})
    },
  })
  return { stream, done }
}

/** Line handler for OpenAI-format streams: passes lines through, reads `usage`, and stops on an `error` object. */
export function openAIStreamReader(reportedCost?: (usage: Record<string, unknown>) => number | null): { onLine: (line: string) => LineResult; usage: () => Usage } {
  let rawUsage: unknown
  return {
    usage: () => readUsage(rawUsage, reportedCost),
    onLine(line) {
      const out = line + '\n'
      if (!line.startsWith('data:')) return { out }
      const data = line.slice(5).trim()
      if (data === '' || data === '[DONE]') return { out }
      let obj: unknown
      try { obj = JSON.parse(data) } catch { return { out } }
      if (typeof obj !== 'object' || obj === null) return { out }
      const event = obj as { usage?: unknown; error?: unknown }
      if (event.error !== undefined && event.error !== null) {
        const message = (event.error as { message?: unknown }).message
        return { error: typeof message === 'string' ? message : JSON.stringify(event.error) }
      }
      if (event.usage) rawUsage = event.usage
      return { out }
    },
  }
}
```

- [ ] **Step 6: Use them in `src/providers/openai-compatible.ts`**

Replace the fetch and body-read code:

```ts
      const { res, stop } = await timedFetch(fetchFn, `${cfg.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }, req.stream ? req.timeouts.firstByteMs : req.timeouts.totalMs)
      try {
        if (!res.ok) throw new ProviderError(res.status, (await readBody(res)).slice(0, ERROR_DETAIL_MAX))
        if (req.stream) {
          if (!res.body) throw new ProviderError(0, 'provider sent no stream body')
          const reader = openAIStreamReader(cfg.reportedCost)
          const { stream, done } = pipeSSE(res.body, { idleTimeoutMs: req.timeouts.idleMs, onLine: reader.onLine, usage: reader.usage })
          return { kind: 'stream', body: stream, done }
        }
        const raw = await readBody(res)
        // ...the JSON checks from Plan 1 stay as they are...
      } finally {
        stop()
      }
```

- [ ] **Step 7: Keep `src/pipeline.ts` building**

Replace `PROVIDER_TIMEOUT_MS` with:

```ts
// Non-streamed call: the whole answer. A long answer from a large model can take over a minute.
const TOTAL_TIMEOUT_MS = 120_000
// Streamed call: the wait for the provider to start answering.
const FIRST_BYTE_TIMEOUT_MS = 60_000
// Streamed call: the longest gap between two chunks. A reasoning model can pause for tens of seconds.
const STREAM_IDLE_TIMEOUT_MS = 90_000
export const TIMEOUTS = { totalMs: TOTAL_TIMEOUT_MS, firstByteMs: FIRST_BYTE_TIMEOUT_MS, idleMs: STREAM_IDLE_TIMEOUT_MS }
```

Pass `timeouts: TIMEOUTS` in the `call` arguments. In the stream `done` handler, read `{ usage, end }` and set `log.status = end === 'complete' ? 'ok' : 'aborted'`. Task 5 finishes this handler.

- [ ] **Step 8: Update Plan 1 tests** that pass `timeoutMs` to an adapter (use `timeouts: { totalMs: 1000, firstByteMs: 1000, idleMs: 1000 }`) and that read `{ usage, aborted }` from `done` (`aborted: false` becomes `end: 'complete'`, `aborted: true` becomes `end: 'client_gone'`). Add to `test/providers.test.ts`:

| Case | Setup | Expect |
|---|---|---|
| non-streamed timeout | fake `fetch` that waits for `init.signal` to abort, then rejects with `signal.reason`; `timeouts.totalMs: 20` | `ProviderError` with `status` 0 and `detail` containing `TimeoutError` |
| streamed first-byte timeout | same fake `fetch`; `stream: true`, `firstByteMs: 20`, `totalMs: 60_000` | `ProviderError` with `status` 0 |
| slow body, non-streamed | fake `fetch` returns a 200 `Response` whose body stream never closes and errors when `init.signal` aborts; `totalMs: 20` | `ProviderError` with `status` 0 |
| stream outlives firstByteMs | fake `fetch` returns a stream at once that sends one chunk, waits 60 ms, sends `[DONE]`; `firstByteMs: 20`, `idleMs: 1000` | the full text arrives and `done` has `end: 'complete'` |

- [ ] **Step 9: Run all tests and the type check. Expect all pass.**

- [ ] **Step 10: Commit**

`git -C /Users/lotus/Documents/github/ai-gateway add packages/gateway && git -C /Users/lotus/Documents/github/ai-gateway commit -m "FIXES: Streams are read by line, errors in a stream are replaced, stalled streams are cut"`

---

### Task 4: Routing: keys, usable models, tier plans

**Files:**
- Create: `src/routing.ts`, `test/routing.test.ts`
- Modify: `src/pipeline.ts` (delete `usableKeys` and `pickCandidates`, call `routeFor`)

**Interfaces:**
- Consumes: `getSetting` (Task 1), `rankForTier`, `Thresholds`, `AuthedToken`, `RunRequest`.
- Produces:
  - `MAX_FALLBACKS = 2`, `GLOBAL_NAMESPACE = '*'`
  - `usableKeys(db, now): Promise<Map<string, ProviderKeyRow>>`
  - `usableModels(db, providers, token, keys): Promise<CatalogModelRow[]>`
  - `readThresholds(db): Promise<Thresholds>`
  - `tierPlan(db, usable, tier, namespace): Promise<CatalogModelRow[]>` (first is the pick, the rest are fallbacks, at most 3)
  - `routeFor(db, providers, token, req, keys): Promise<CatalogModelRow[]>`

- [ ] **Step 1: Write the failing tests** in `test/routing.test.ts`

Set up each test with `makeDeps()` and `seed(deps)`, then insert extra rows. Use `model(id, over)` from the helpers. `token` below is `await authenticate(deps.db, 'Bearer ' + seeded.token, deps.now())`.

`usableKeys`:

| Case | Rows for provider `openrouter` | Expect |
|---|---|---|
| newest active wins | `k1` active created 1, `k2` active created 2 | `k2` |
| same time, id breaks the tie | `ka` and `kb` active, both created 5 | `kb` |
| active beats a newer draining key | `k1` active created 1, `k2` draining created 2, `drain_until` null | `k1` |
| draining key is used while it drains | only `k2` draining, `drain_until` = now + 1000 | `k2` |
| draining key past its time is not used | only `k2` draining, `drain_until` = now | no entry |
| retired key is never used | only `k3` retired | no entry |

`usableModels`:

| Case | Expect |
|---|---|
| a `pending` model | left out |
| a model with `price_source: 'none'` and status `active` | left out |
| a model whose provider has no usable key | left out |
| a model whose provider is not in the `providers` argument | left out |
| token with `allowedModels: ['openrouter/anthropic/claude-opus-5.5']` | only that model |

`tierPlan` (first delete the two models that `seed()` adds, so only these five are in the catalog: `a` price 1/5 quality 70 speed 80; `b` 2/10 quality 80 speed 80; `c` 3/15 quality 90 speed 80; `d` 4/20 quality 95 speed 80; `f` free, 0/0, `is_free: 1`, quality 40 speed 80; ids are `openrouter/x/a` and so on):

| Case | `tier_settings` rows | Call | Expect ids |
|---|---|---|---|
| no settings | none | `cheapest`, `billing.x` | `f, a, b` (three at most) |
| global pin | `*`/`smartest` pin `a` | `smartest`, `billing.x` | `a, d, c` |
| namespace row beats the global row | `*`/`smartest` pin `a`; `billing.x`/`smartest` pin `b` | `smartest`, `billing.x` | `b, d, c` |
| the namespace row is not used for another namespace | same rows | `smartest`, `sales.y` | `a, d, c` |
| fallback list with no pin | `*`/`smartest` fallbacks `["a"]` | `smartest` | `d, a, c` |
| pin and fallback list | `*`/`smartest` pin `b`, fallbacks `["a","c"]` | `smartest` | `b, a, c` |
| a pinned model that is not usable is skipped | `*`/`smartest` pin `openrouter/x/gone` | `smartest` | `d, c, b` |
| a paid pin on `free` is ignored | `*`/`free` pin `d`, fallbacks `["a"]` | `free` | `f` |
| a pin listed again in fallbacks appears once | `*`/`smartest` pin `d`, fallbacks `["d","c"]` | `smartest` | `d, c, b` |
| fallback text that is not JSON is ignored | `*`/`smartest` fallbacks `{broken` | `smartest` | `d, c, b` |
| saved thresholds are used | setting `tiers.thresholds` = `{ fastCheapMinSpeed: 90, fastSmartMinSpeed: 60, fastSmartMinQuality: 75 }` | `fast-cheap` | empty |
| saved thresholds with a missing field fall back to defaults | setting `tiers.thresholds` = `{ fastCheapMinSpeed: 90 }` written as raw JSON | `fast-cheap` | `f, a, b` |

`routeFor`: a pinned `req.model` that is usable returns only that model; one that is not returns `model_not_allowed`.

- [ ] **Step 2: Run it. Expect failure** ("Cannot find module '../src/routing'").

- [ ] **Step 3: Write `src/routing.ts`**

```ts
import { DEFAULT_THRESHOLDS, rankForTier, type Thresholds, type Tier } from './catalog/tiers'
import type { CatalogModelRow, Db, ProviderKeyRow } from './db/types'
import type { RunRequest } from './envelope'
import { fail } from './errors'
import type { ProviderAdapter } from './providers/types'
import { getSetting } from './settings'
import type { AuthedToken } from './tokens'

// The brief, section 4.3: try the next model up to 2 times.
export const MAX_FALLBACKS = 2

/** The `namespace` value of a tier_settings row that applies to every namespace. */
export const GLOBAL_NAMESPACE = '*'

/**
 * One usable key per provider. The newest active key wins. A draining key is used only when the
 * provider has no active key, and only until its drain time. Retired keys are never used.
 */
export async function usableKeys(db: Db, now: number): Promise<Map<string, ProviderKeyRow>> {
  const rows = await db.selectFrom('provider_keys').selectAll()
    .where('status', 'in', ['active', 'draining'])
    .orderBy('created_at', 'desc').orderBy('id', 'desc').execute()
  const byProvider = new Map<string, ProviderKeyRow>()
  for (const r of rows) {
    if (r.status === 'draining' && r.drain_until !== null && now >= r.drain_until) continue
    const have = byProvider.get(r.provider)
    if (!have || (have.status === 'draining' && r.status === 'active')) byProvider.set(r.provider, r)
  }
  return byProvider
}

/** Active models with a known price, a usable key, an adapter, and permission from the token. */
export async function usableModels(db: Db, providers: Record<string, ProviderAdapter>, token: Pick<AuthedToken, 'allowedModels'>, keys: Map<string, ProviderKeyRow>): Promise<CatalogModelRow[]> {
  const active = await db.selectFrom('catalog_models').selectAll()
    .where('status', '=', 'active').where('price_source', '!=', 'none').execute()
  return active.filter((m) =>
    keys.has(m.provider) && Object.hasOwn(providers, m.provider) &&
    (token.allowedModels === null || token.allowedModels.includes(m.id)))
}

const isScore = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100

/** The saved thresholds. A saved value with a missing or bad field is ignored as a whole. */
export async function readThresholds(db: Db): Promise<Thresholds> {
  const t = await getSetting(db, 'tiers.thresholds') as Partial<Thresholds> | null
  if (t && isScore(t.fastCheapMinSpeed) && isScore(t.fastSmartMinSpeed) && isScore(t.fastSmartMinQuality)) {
    return { fastCheapMinSpeed: t.fastCheapMinSpeed, fastSmartMinSpeed: t.fastSmartMinSpeed, fastSmartMinQuality: t.fastSmartMinQuality }
  }
  return DEFAULT_THRESHOLDS
}

function idList(text: string | null): string[] {
  if (text === null) return []
  try {
    const v: unknown = JSON.parse(text)
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  } catch { return [] }
}

/**
 * The models to try for a tier, in order: the pick, then up to MAX_FALLBACKS fallbacks.
 * Order: the admin's pinned model, else the tier rule's first model; then the admin's fallback list;
 * then the rest of the tier rule's order. Settings for the exact namespace win over the global row.
 * On the `free` tier, a pinned or fallback model that is not free is ignored.
 */
export async function tierPlan(db: Db, usable: CatalogModelRow[], tier: Tier, namespace: string): Promise<CatalogModelRow[]> {
  const ranked = rankForTier(usable, tier, await readThresholds(db))
  const rows = await db.selectFrom('tier_settings').selectAll()
    .where('tier', '=', tier).where('namespace', 'in', [namespace, GLOBAL_NAMESPACE]).execute()
  const setting = rows.find((r) => r.namespace === namespace) ?? rows.find((r) => r.namespace === GLOBAL_NAMESPACE)
  if (!setting) return ranked.slice(0, 1 + MAX_FALLBACKS)

  const byId = new Map(usable.map((m) => [m.id, m]))
  const named = (ids: string[]) => ids
    .map((id) => byId.get(id))
    .filter((m): m is CatalogModelRow => m !== undefined && (tier !== 'free' || m.is_free === 1))
  const pin = setting.pinned_model === null ? [] : named([setting.pinned_model])
  const order = [...(pin.length > 0 ? pin : ranked.slice(0, 1)), ...named(idList(setting.fallback_models)), ...ranked]
  return [...new Map(order.map((m) => [m.id, m])).values()].slice(0, 1 + MAX_FALLBACKS)
}

/** The models to try for one request. A request that names a model gets that model only, with no fallback. */
export async function routeFor(db: Db, providers: Record<string, ProviderAdapter>, token: AuthedToken, req: Pick<RunRequest, 'tier' | 'model' | 'namespace'>, keys: Map<string, ProviderKeyRow>): Promise<CatalogModelRow[]> {
  const usable = await usableModels(db, providers, token, keys)
  if (req.model !== null) {
    const pinned = usable.find((m) => m.id === req.model)
    if (!pinned) throw fail('model_not_allowed', `Model "${req.model}" is not available to this token.`, 'Call GET /v1/models to list the models this token may use.')
    return [pinned]
  }
  return tierPlan(db, usable, req.tier!, req.namespace)
}
```

- [ ] **Step 4: Use it in `src/pipeline.ts`**

Delete `usableKeys` and `pickCandidates`. Step 4 of `handleCall` becomes:

```ts
    const keys = await usableKeys(deps.db, log.time)
    const candidates = await routeFor(deps.db, deps.providers, token, req, keys)
```

- [ ] **Step 5: Run all tests and the type check. Expect all pass,** then once on Postgres.

- [ ] **Step 6: Commit**

`git -C /Users/lotus/Documents/github/ai-gateway add packages/gateway && git -C /Users/lotus/Documents/github/ai-gateway commit -m "ADDS: Routing with tier thresholds, pins, fallback lists, key drain times"`

---

### Task 5: Fallback in the call path

**Files:**
- Modify: `src/pipeline.ts`, `test/pipeline.test.ts`

**Interfaces:**
- Consumes: `routeFor` (Task 4), `StreamEnd` (Task 3).
- Produces: no new export. `call_logs.attempts` holds one entry per attempt, `attempt_count` its length.

- [ ] **Step 1: Write the failing tests** in `test/pipeline.test.ts`

Helper for these tests: a fake `fetch` that reads the `model` field of each request body, records it in an array, and answers from a map of provider model id to a function. Seed three active models for tier `smartest`: `openrouter/x/top` (quality 99), `openrouter/x/mid` (quality 90), `openrouter/x/low` (quality 80), plus the two from `seed()` at lower quality.

| Case | Provider behaviour | Expect |
|---|---|---|
| fallback on 500 | `x/top` 500 with body `boom`, `x/mid` 200 | HTTP 200; answer `model` is `openrouter/x/mid`; one log row, `status: 'ok'`, `model: 'openrouter/x/mid'`, `attempt_count: 2`, attempts `[{…top, status: 500, error: 'boom'}, {…mid, status: 200}]` |
| fallback on 429 | `x/top` 429, `x/mid` 200 | same shape, first attempt `status: 429` |
| fallback on timeout | `x/top` rejects with a `TimeoutError`, `x/mid` 200 | HTTP 200, first attempt `status: 0` |
| Review Focus 5 | `x/top` 500, `x/mid` timeout, `x/low` 200 | HTTP 200 from `x/low`, `attempt_count: 3`; a second call with the same `request_id` returns `request_id_reused` |
| at most 2 fallbacks | all models return 500 | HTTP 502 `provider_error`; fetch was called 3 times, not 5; `attempt_count: 3`; `status: 'failed'` |
| no fallback on 400 | `x/top` 400 | HTTP 502 `provider_error`, message `The provider returned HTTP 400.`; fetch called once |
| a model named by the caller has no fallback | request `model: 'openrouter/x/top'`, `x/top` 500 | HTTP 502; fetch called once |
| id is released after clean failures | all three return 500 | a second call with the same `request_id` is not `request_id_reused` |
| id is kept when any attempt timed out | `x/top` timeout, `x/mid` 500, `x/low` 500 | a second call with the same `request_id` returns `request_id_reused`; the fix text says to send a new request_id |
| id is kept when an attempt gave an unusable 200 | `x/top` 200 with body `not json`, others 500 | same as the row above |
| fallback works for a streamed call | `x/top` 500, `x/mid` 200 stream fixture; request `stream: true` | the stream text arrives; after `settle()`, one log row with `attempt_count: 2`, `status: 'ok'` |
| fallback uses the key of the second provider | second model is on provider `openai` with its own key `sk-openai-test-9999` | the second fetch has `authorization: Bearer sk-openai-test-9999`; log `provider: 'openai'`, `provider_key_label` of that key |
| error in a stream (Review Focus 3) | stream sends one content chunk, then `data: {"error":{"code":502,"message":"upstream detail sk-or-test-key-1234"}}` | caller text ends with `SAFE_STREAM_ERROR` and does not contain `upstream detail`; log row `status: 'failed'`, `error_code: 'provider_error'`; last attempt is `{ status: 200, error: 'upstream detail [provider key]' }` |
| caller stops reading a stream | read one chunk, cancel | log row `status: 'aborted'`, `error_code: null` |
| internal error before the provider call frees the id | make `decryptSecret` fail by storing a `wrapped_key` of `'AAAA'` for the key | HTTP 500 `internal_error`; a second call with the same `request_id` and a fixed key is not `request_id_reused` |

- [ ] **Step 2: Run them. Expect failures.**

- [ ] **Step 3: Rewrite steps 5 to 7 of `handleCall`**

Declare `let reserved: { tokenId: string; requestId: string } | null = null` before the outer `try`. Replace the code from the `reserveRequestId` call down to the end of the `try` block with:

```ts
    // 5. Each request_id is used once per token per 24 hours. Rejected calls above do not use it up.
    if (!(await reserveRequestId(deps.db, token.id, req.requestId, log.time))) {
      throw fail('request_id_reused', `request_id "${req.requestId}" was already used by this token in the last 24 hours.`, 'Send a new UUID as request_id for every call.')
    }
    reserved = { tokenId: token.id, requestId: req.requestId }

    // 6. Call the provider. On a 5xx, 429, timeout, or unusable answer, try the next candidate.
    let model = first
    let result: ProviderResult | undefined
    let lastError: ProviderError | undefined
    // True once any attempt may have been billed: a timeout, a dropped connection, or a 200 answer that could not be used.
    let mayHaveBilled = false
    let apiKey = ''
    for (const candidate of candidates) {
      model = candidate
      const key = keys.get(candidate.provider)!
      Object.assign(log, { provider: candidate.provider, provider_key_label: key.label, model: candidate.id })
      apiKey = await decryptSecret(deps.masterKey, key)
      try {
        result = await deps.providers[candidate.provider]!.call({
          model: candidate.provider_model_id, messages: req.messages, maxOutputTokens: req.maxOutputTokens,
          temperature: req.temperature, stream: req.stream, passthrough: req.passthrough, timeouts: TIMEOUTS,
        }, apiKey, deps.fetch)
        log.attempts.push({ model: candidate.id, provider: candidate.provider, status: 200 })
        break
      } catch (e) {
        if (!(e instanceof ProviderError)) throw e
        // The provider's own text stays in the log. It is not sent to the caller.
        log.attempts.push({ model: candidate.id, provider: candidate.provider, status: e.status, error: scrub(e.detail, apiKey) })
        lastError = e
        if (e.status === 0 || e.answered) mayHaveBilled = true
        if (!e.retryable) break
      }
    }

    if (!result) {
      const e = lastError!
      log.status = 'failed'
      // The id is released only when no attempt can have been billed, so a retry with the same id is safe.
      if (!mayHaveBilled) {
        await releaseRequestId(deps.db, token.id, req.requestId)
        reserved = null
      }
      const what = e.answered ? 'The provider answered, but the answer could not be used.'
        : e.status === 0 ? 'The provider did not answer in time.'
        : `The provider returned HTTP ${e.status}.`
      throw fail('provider_error', what, mayHaveBilled
        ? 'Send a new request_id to try again. A provider may have charged for this attempt.'
        : 'Try again. If it keeps failing, check the provider status page or the call log.')
    }

    // 7. Answer and log.
    if (result.kind === 'stream') {
      const streamed = model
      const streamKey = apiKey
      deps.defer(result.done.then(async ({ usage, end, detail }) => {
        applyUsage(log, usage, streamed)
        if (end === 'complete') log.status = 'ok'
        else if (end === 'client_gone') log.status = 'aborted'
        else {
          log.status = 'failed'
          log.error_code = 'provider_error'
          log.attempts[log.attempts.length - 1] = { model: streamed.id, provider: streamed.provider, status: 200, error: scrub(detail ?? 'the stream failed', streamKey) }
        }
        await writeLog(deps.db, log, deps.now())
      }).catch((err: unknown) => { console.error(`gateway: could not write the log row for a streamed call. ${describeError(err)}`) }))
      return new Response(result.body, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'x-gw-model': model.id } })
    }
```

The non-streamed answer code after it stays as in Plan 1. Above `handleCall` add:

```ts
/** Removes the provider key from provider error text before it is stored. */
const scrub = (text: string, apiKey: string) => (apiKey === '' ? text : text.replaceAll(apiKey, '[provider key]'))
```

Rename the Plan 1 variable: `const first = candidates[0]`, and keep the `no_model_available` check on `first`. Import `ProviderResult` and `TIMEOUTS` is already in this file.

In the outer `catch`, inside `if (!(e instanceof GatewayError)) {`, add after `log.status = 'failed'`:

```ts
      // No provider was reached, so nothing was billed. Free the id so the caller can try again with it.
      if (reserved && log.attempts.length === 0) {
        await releaseRequestId(deps.db, reserved.tokenId, reserved.requestId).catch(() => {})
      }
```

- [ ] **Step 4: Run all tests and the type check. Expect all pass,** then once on Postgres. Plan 1 tests whose expected message or fix text changed are updated to the text above.

- [ ] **Step 5: Commit**

`git -C /Users/lotus/Documents/github/ai-gateway add packages/gateway && git -C /Users/lotus/Documents/github/ai-gateway commit -m "ADDS: Fallback to the next model, with every attempt logged"`

---

### Task 6: Anthropic adapter

**Files:**
- Create: `src/providers/anthropic.ts`, `test/anthropic.test.ts`, `test/fixtures/anthropic-message.json`, `test/fixtures/anthropic-stream.txt`
- Modify: `src/providers/index.ts`

**Interfaces:**
- Consumes: `timedFetch`, `readBody`, `ERROR_DETAIL_MAX`, `UNUSABLE_ANSWER_STATUS` (Task 3), `pipeSSE`, `LineResult`.
- Produces: `anthropic: ProviderAdapter` (id `anthropic`), `PROVIDERS.anthropic`. Its JSON answer and its stream are in the OpenAI format, so `/v1/chat/completions` callers need no change.

- [ ] **Step 1: Write the fixtures**

`test/fixtures/anthropic-message.json`:

```json
{ "id": "msg_01", "type": "message", "role": "assistant", "model": "claude-haiku-5-5",
  "content": [{ "type": "text", "text": "The invoice " }, { "type": "text", "text": "total is $40." }],
  "stop_reason": "end_turn", "stop_sequence": null,
  "usage": { "input_tokens": 100, "output_tokens": 30, "cache_read_input_tokens": 20, "cache_creation_input_tokens": 5 } }
```

`test/fixtures/anthropic-stream.txt` (each event is an `event:` line, a `data:` line, and a blank line):

```
event: message_start
data: {"type":"message_start","message":{"id":"msg_01","type":"message","role":"assistant","model":"claude-haiku-5-5","content":[],"usage":{"input_tokens":25,"output_tokens":1,"cache_read_input_tokens":10}}}

event: content_block_start
data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}

event: ping
data: {"type":"ping"}

event: content_block_delta
data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hello"}}

event: content_block_delta
data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":" there"}}

event: content_block_stop
data: {"type":"content_block_stop","index":0}

event: message_delta
data: {"type":"message_delta","delta":{"stop_reason":"max_tokens","stop_sequence":null},"usage":{"output_tokens":15}}

event: message_stop
data: {"type":"message_stop"}

```

- [ ] **Step 2: Write the failing tests** in `test/anthropic.test.ts`

Use a fake `fetch` that records the URL, headers, and parsed body. `T = { totalMs: 1000, firstByteMs: 1000, idleMs: 1000 }`.

| Case | Request | Expect |
|---|---|---|
| request shape | messages `[system 'Be brief', developer 'Use USD', user 'hi', assistant 'hello', user [{type:'text',text:'a'},{type:'text',text:'b'}]]`, `maxOutputTokens: 50`, `temperature: 0.2`, `passthrough: { stop: ['END'], seed: 7 }`, key `sk-ant-test` | URL `https://api.anthropic.com/v1/messages`; headers `x-api-key: sk-ant-test`, `anthropic-version: 2026-10-21`; body equals `{ model, max_tokens: 50, stream: false, system: 'Be brief\n\nUse USD', messages: [{role:'user',content:'hi'},{role:'assistant',content:'hello'},{role:'user',content:[{type:'text',text:'a'},{type:'text',text:'b'}]}], stop_sequences: ['END'] }`. No `temperature`, no `seed`. |
| default output limit | `maxOutputTokens: null` | body `max_tokens` is `4096` |
| `stop` as one string | `passthrough: { stop: 'END' }` | `stop_sequences: ['END']` |
| answer | fixture `anthropic-message.json` | `text` is `The invoice total is $40.`; `finishReason` `stop`; `usage` `{ inputTokens: 125, outputTokens: 30, cachedTokens: 20, reportedCostUsd: null }`; `json` equals `{ id: 'msg_01', object: 'chat.completion', model: 'claude-haiku-5-5', choices: [{ index: 0, message: { role: 'assistant', content: 'The invoice total is $40.' }, finish_reason: 'stop' }], usage: { prompt_tokens: 125, completion_tokens: 30, total_tokens: 155, prompt_tokens_details: { cached_tokens: 20 } } }` |
| stop reasons | `stop_reason` `max_tokens`, `stop_sequence`, `refusal` | `finishReason` `length`, `stop`, `refusal` |
| stream | fixture `anthropic-stream.txt`, `stream: true` | body text is exactly: `data: {"id":"msg_01","object":"chat.completion.chunk","model":"claude-haiku-5-5","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}`, then the same shape with `delta: {"content":"Hello"}`, then `{"content":" there"}`, then `"delta":{},"finish_reason":"length"`, then `"choices":[],"usage":{"prompt_tokens":35,"completion_tokens":15,"total_tokens":50,"prompt_tokens_details":{"cached_tokens":10}}`, then `data: [DONE]`; each followed by a blank line. `done` is `{ usage: { inputTokens: 35, outputTokens: 15, cachedTokens: 10, reportedCostUsd: null }, end: 'complete' }` |
| error event in a stream | after `message_start`: `event: error` / `data: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}` | text ends with `SAFE_STREAM_ERROR`; `done` has `end: 'upstream_failed'`, `detail: 'overloaded_error: Overloaded'` |
| HTTP 529 | status 529, body `{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}` | `ProviderError` `status: 529`, `retryable: true` |
| HTTP 400 | status 400 | `ProviderError` `status: 400`, `retryable: false` |
| tools are refused before any network call | `passthrough: { tools: [{}] }` | `ProviderError` `status: 400`, `detail` contains `tools`; fetch not called |
| `response_format` is refused | `passthrough: { response_format: {} }` | same, `detail` contains `response_format` |
| an image part is refused | user content `[{ type: 'image_url', image_url: {} }]` | same, `detail` contains `text content only` |
| a `tool` role message is refused | a message with role `tool` | same |
| answer that is not JSON | 200, body `nope` | `ProviderError` `status: 502`, `answered: true` |
| answer with no text block | 200, `content: []` | `text` is `''`, no throw |

- [ ] **Step 3: Run it. Expect failure** ("Cannot find module").

- [ ] **Step 4: Write `src/providers/anthropic.ts`**

```ts
import type { Usage } from '../cost'
import { ERROR_DETAIL_MAX, readBody, timedFetch, UNUSABLE_ANSWER_STATUS } from './http'
import { pipeSSE, type LineResult } from './sse'
import { ProviderError, type ProviderAdapter, type ProviderRequest } from './types'

const BASE_URL = 'https://api.anthropic.com/v1'
// The API version this adapter was written against (docs read 2026-11-18). This version rejects
// `temperature`, `top_p`, and `top_k` with a 400 on every model, so the adapter never sends them.
const API_VERSION = '2026-10-21'
// The Messages API requires max_tokens. Used when the caller sets no limit. 4096 is within every
// current Claude model's output limit.
const DEFAULT_MAX_TOKENS = 4096

// A request this adapter cannot translate is refused before any network call. Status 400 is not retried.
const unsupported = (what: string) =>
  new ProviderError(400, `The gateway's Anthropic adapter supports text content only. Not supported: ${what}. Use a model from another provider for this request.`)

const num = (v: unknown): number => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : 0)

type Block = { type: 'text'; text: string }

/** Message content as Anthropic accepts it: a string, or text blocks. */
function textContent(content: unknown): string | Block[] {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content.map((part) => {
      const p = part as { type?: unknown; text?: unknown }
      if (p?.type !== 'text' || typeof p.text !== 'string') throw unsupported('a message part that is not text')
      return { type: 'text', text: p.text }
    })
  }
  throw unsupported('message content that is not a string or a list of text parts')
}

const flat = (content: string | Block[]) => (typeof content === 'string' ? content : content.map((b) => b.text).join(''))

function buildBody(req: ProviderRequest): Record<string, unknown> {
  for (const field of ['tools', 'tool_choice', 'response_format']) {
    if (req.passthrough[field] !== undefined) throw unsupported(field)
  }
  const system: string[] = []
  const messages: { role: 'user' | 'assistant'; content: string | Block[] }[] = []
  for (const m of req.messages) {
    if (m.role === 'system' || m.role === 'developer') system.push(flat(textContent(m.content)))
    else if (m.role === 'user' || m.role === 'assistant') messages.push({ role: m.role, content: textContent(m.content) })
    else throw unsupported(`a message with role "${m.role}"`)
  }
  const body: Record<string, unknown> = { model: req.model, max_tokens: req.maxOutputTokens ?? DEFAULT_MAX_TOKENS, stream: req.stream, messages }
  if (system.length > 0) body.system = system.join('\n\n')
  const stop = req.passthrough.stop
  if (typeof stop === 'string') body.stop_sequences = [stop]
  else if (Array.isArray(stop)) body.stop_sequences = stop.filter((s) => typeof s === 'string')
  return body
}

// Anthropic's stop reasons, as OpenAI finish reasons. An unknown reason is passed on unchanged.
const FINISH: Record<string, string> = { end_turn: 'stop', stop_sequence: 'stop', max_tokens: 'length', tool_use: 'tool_calls' }
const finishReason = (stop: unknown): string | null => (typeof stop === 'string' ? FINISH[stop] ?? stop : null)

/** `input_tokens` leaves out cached tokens. The gateway's input count includes them, like the OpenAI format. */
function usageOf(u: Record<string, unknown>): Usage {
  const cached = num(u.cache_read_input_tokens)
  return { inputTokens: num(u.input_tokens) + cached + num(u.cache_creation_input_tokens), outputTokens: num(u.output_tokens), cachedTokens: cached, reportedCostUsd: null }
}

const openAIUsage = (u: Usage) => ({
  prompt_tokens: u.inputTokens, completion_tokens: u.outputTokens, total_tokens: u.inputTokens + u.outputTokens,
  prompt_tokens_details: { cached_tokens: u.cachedTokens },
})

const record = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : {})

/** Turns Anthropic stream events into OpenAI-format chunks. */
function streamReader(): { onLine: (line: string) => LineResult; usage: () => Usage } {
  let id = ''
  let model = ''
  let start: Record<string, unknown> = {}
  let outputTokens = 0
  let stop: unknown = null
  const usage = (): Usage => ({ ...usageOf(start), outputTokens })
  const chunk = (delta: Record<string, unknown>, finish: string | null) =>
    `data: ${JSON.stringify({ id, object: 'chat.completion.chunk', model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
  return {
    usage,
    onLine(line) {
      // `event:` lines, comments, and blank lines carry nothing the data line does not.
      if (!line.startsWith('data:')) return { out: '' }
      let event: Record<string, unknown>
      try { event = record(JSON.parse(line.slice(5))) } catch { return { out: '' } }
      switch (event.type) {
        case 'message_start': {
          const message = record(event.message)
          id = typeof message.id === 'string' ? message.id : ''
          model = typeof message.model === 'string' ? message.model : ''
          start = record(message.usage)
          outputTokens = num(start.output_tokens)
          return { out: chunk({ role: 'assistant', content: '' }, null) }
        }
        case 'content_block_delta': {
          const delta = record(event.delta)
          return { out: delta.type === 'text_delta' && typeof delta.text === 'string' ? chunk({ content: delta.text }, null) : '' }
        }
        case 'message_delta': {
          // The counts in message_delta are totals so far, not additions.
          const u = record(event.usage)
          if (u.output_tokens !== undefined) outputTokens = num(u.output_tokens)
          stop = record(event.delta).stop_reason ?? stop
          return { out: '' }
        }
        case 'message_stop':
          return { out: chunk({}, finishReason(stop) ?? 'stop') + `data: ${JSON.stringify({ id, object: 'chat.completion.chunk', model, choices: [], usage: openAIUsage(usage()) })}\n\ndata: [DONE]\n\n` }
        case 'error': {
          const err = record(event.error)
          return { error: `${typeof err.type === 'string' ? err.type : 'error'}: ${typeof err.message === 'string' ? err.message : 'no message'}` }
        }
        default:
          return { out: '' }
      }
    },
  }
}

/** Adapter for Anthropic's Messages API. Answers are returned in the OpenAI format. */
export const anthropic: ProviderAdapter = {
  id: 'anthropic',
  async call(req, apiKey, fetchFn) {
    const body = buildBody(req)
    const { res, stop } = await timedFetch(fetchFn, `${BASE_URL}/messages`, {
      method: 'POST',
      headers: { 'x-api-key': apiKey, 'anthropic-version': API_VERSION, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }, req.stream ? req.timeouts.firstByteMs : req.timeouts.totalMs)
    try {
      if (!res.ok) throw new ProviderError(res.status, (await readBody(res)).slice(0, ERROR_DETAIL_MAX))
      if (req.stream) {
        if (!res.body) throw new ProviderError(0, 'provider sent no stream body')
        const reader = streamReader()
        const { stream, done } = pipeSSE(res.body, { idleTimeoutMs: req.timeouts.idleMs, onLine: reader.onLine, usage: reader.usage })
        return { kind: 'stream', body: stream, done }
      }
      const raw = await readBody(res)
      let parsed: unknown
      try { parsed = JSON.parse(raw) } catch { throw new ProviderError(UNUSABLE_ANSWER_STATUS, 'invalid JSON in provider answer', true) }
      const message = record(parsed)
      if (message.type !== 'message' || !Array.isArray(message.content)) throw new ProviderError(UNUSABLE_ANSWER_STATUS, 'provider answer is not a message', true)
      const text = (message.content as unknown[]).map((b) => { const block = record(b); return block.type === 'text' && typeof block.text === 'string' ? block.text : '' }).join('')
      const usage = usageOf(record(message.usage))
      const finish = finishReason(message.stop_reason)
      return {
        kind: 'json', text, finishReason: finish, usage,
        json: {
          id: message.id, object: 'chat.completion', model: message.model,
          choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: finish }],
          usage: openAIUsage(usage),
        },
      }
    } finally {
      stop()
    }
  },
}
```

Add `anthropic` to `PROVIDERS` in `src/providers/index.ts`:

```ts
  // Anthropic has its own request format. See providers/anthropic.ts.
  anthropic,
```

- [ ] **Step 5: Run all tests and the type check. Expect all pass.**

- [ ] **Step 6: Commit**

`git -C /Users/lotus/Documents/github/ai-gateway add packages/gateway && git -C /Users/lotus/Documents/github/ai-gateway commit -m "ADDS: Anthropic adapter for text calls, streamed and not"`

---

### Task 7: Catalog sources

**Files:**
- Create: `src/catalog/sources/types.ts`, `openrouter.ts`, `zenmux.ts`, `openai.ts`, `anthropic.ts`, `google.ts`, `index.ts`; `test/sources.test.ts`; fixtures `test/fixtures/models-openrouter.json`, `models-zenmux.json`, `models-openai.json`, `models-anthropic-1.json`, `models-anthropic-2.json`, `models-google-1.json`, `models-google-2.json`

**Interfaces:**
- Produces:

```ts
// src/catalog/sources/types.ts
export interface SourceModel {
  providerModelId: string
  contextWindow: number | null
  /** USD per 1,000,000 tokens. null when the provider lists no price. */
  inputPrice: number | null
  outputPrice: number | null
  cachedInputPrice: number | null
  modalities: string[]
}
export interface CatalogSource {
  provider: string
  /** Lists the provider's models. Throws SourceError on any failure. */
  list(apiKey: string, fetchFn: typeof fetch): Promise<SourceModel[]>
}
/** `message` never holds a key and is safe to store. */
export class SourceError extends Error { constructor(message: string) { super(message); this.name = 'SourceError' } }
```

  - `getJson(fetchFn, url, headers): Promise<unknown>` in `types.ts`
  - `SOURCES: Record<string, CatalogSource>` in `index.ts`
  - `openRouterPublicPrices(fetchFn): Promise<Map<string, { inputPrice: number; outputPrice: number; cachedInputPrice: number | null }>>` in `openrouter.ts`, keyed by OpenRouter model id

- [ ] **Step 1: Write the fixtures.** Shapes come from the research file. Keep each small.

`models-openrouter.json`:

```json
{ "data": [
  { "id": "anthropic/claude-haiku-5.5", "name": "Claude Haiku 5.5", "context_length": 200000,
    "architecture": { "input_modalities": ["text", "image"], "output_modalities": ["text"] },
    "pricing": { "prompt": "0.000001", "completion": "0.000005", "input_cache_read": "0.0000001" } },
  { "id": "vendor/small:free", "name": "Small (free)", "context_length": 32000,
    "architecture": { "input_modalities": ["text"], "output_modalities": ["text"] },
    "pricing": { "prompt": "0", "completion": "0" } },
  { "id": "openrouter/auto", "name": "Auto Router", "context_length": 2000000,
    "architecture": { "input_modalities": ["text"], "output_modalities": ["text"] },
    "pricing": { "prompt": "-1", "completion": "-1" } },
  { "id": "vendor/odd", "name": "Odd", "context_length": 1000,
    "architecture": { "input_modalities": ["text"], "output_modalities": ["text"] },
    "pricing": { "prompt": "abc", "completion": "0.000001" } },
  { "id": "vendor/tiny", "name": "Tiny", "context_length": 8000,
    "architecture": { "input_modalities": ["text"], "output_modalities": ["text"] },
    "pricing": { "prompt": "0.00000028", "completion": "0.0000011" } },
  { "name": "No id" }
], "total_count": 6, "links": { "next": null } }
```

`models-zenmux.json`:

```json
{ "data": [
  { "id": "anthropic/claude-sonnet-4.5", "object": "model", "display_name": "Anthropic: Claude Sonnet 4.5",
    "input_modalities": ["text", "image", "file"], "output_modalities": ["text"], "context_length": 200000,
    "pricings": {
      "prompt": [
        { "value": 6, "unit": "perMTokens", "currency": "USD", "conditions": { "prompt_tokens": { "unit": "kTokens", "gte": 200 } } },
        { "value": 3, "unit": "perMTokens", "currency": "USD", "conditions": { "prompt_tokens": { "unit": "kTokens", "gte": 0, "lt": 200 } } } ],
      "completion": [
        { "value": 15, "unit": "perMTokens", "currency": "USD", "conditions": { "prompt_tokens": { "unit": "kTokens", "gte": 0, "lt": 200 } } },
        { "value": 22.5, "unit": "perMTokens", "currency": "USD", "conditions": { "prompt_tokens": { "unit": "kTokens", "gte": 200 } } } ],
      "input_cache_read": [ { "value": 0.3, "unit": "perMTokens", "currency": "USD" } ] } },
  { "id": "vendor/free-one", "context_length": 8000, "input_modalities": ["text"], "output_modalities": ["text"],
    "pricings": { "prompt": [ { "value": 0, "unit": "perMTokens", "currency": "USD" } ], "completion": [ { "value": 0, "unit": "perMTokens", "currency": "USD" } ] } },
  { "id": "vendor/per-second", "context_length": 8000, "input_modalities": ["text"], "output_modalities": ["text"],
    "pricings": { "prompt": [ { "value": 1, "unit": "perSecond", "currency": "USD" } ], "completion": [ { "value": 1, "unit": "perMTokens", "currency": "EUR" } ] } }
] }
```

`models-openai.json`: `{ "object": "list", "data": [ { "id": "gpt-5", "object": "model", "created": 1, "owned_by": "openai" }, { "id": "text-embedding-3-small", "object": "model", "created": 1, "owned_by": "openai" } ] }`

`models-anthropic-1.json`: `{ "data": [ { "type": "model", "id": "claude-opus-5-5", "display_name": "Claude Opus 5.5", "max_input_tokens": 500000, "max_tokens": 64000, "lifecycle": "active" } ], "first_id": "claude-opus-5-5", "last_id": "claude-opus-5-5", "has_more": true }`

`models-anthropic-2.json`: `{ "data": [ { "type": "model", "id": "claude-haiku-5-5", "display_name": "Claude Haiku 5.5", "max_input_tokens": null, "max_tokens": 32000, "lifecycle": "active" } ], "first_id": "claude-haiku-5-5", "last_id": "claude-haiku-5-5", "has_more": false }`

`models-google-1.json`: `{ "models": [ { "name": "models/gemini-3-flash", "baseModelId": "gemini-3-flash", "displayName": "Gemini 3 Flash", "inputTokenLimit": 1000000, "outputTokenLimit": 65536, "supportedGenerationMethods": ["generateContent", "countTokens"] }, { "name": "models/text-embedding-005", "inputTokenLimit": 2048, "supportedGenerationMethods": ["embedContent"] } ], "nextPageToken": "p2" }`

`models-google-2.json`: `{ "models": [ { "name": "models/gemini-3-pro", "inputTokenLimit": 2000000, "supportedGenerationMethods": ["generateContent"] } ] }`

- [ ] **Step 2: Write the failing tests** in `test/sources.test.ts`

A fake `fetch` answers by URL and records each URL and its headers.

| Source | Expect |
|---|---|
| openrouter | Calls `https://openrouter.ai/api/v1/models` with `authorization: Bearer <key>`. Returns exactly three models: `anthropic/claude-haiku-5.5` `{ contextWindow: 200000, inputPrice: 1, outputPrice: 5, cachedInputPrice: 0.1, modalities: ['text', 'image'] }`; `vendor/small:free` with prices `0`, `0`, cached `null`; `vendor/tiny` with `inputPrice` exactly `0.28` and `outputPrice` exactly `1.1`. `openrouter/auto` (price -1, Review Focus 1), `vendor/odd` (price not a number), and the entry with no id are left out. |
| `openRouterPublicPrices` | Sends no `authorization` header. Map has `anthropic/claude-haiku-5.5` → `{ inputPrice: 1, outputPrice: 5, cachedInputPrice: 0.1 }` and no `openrouter/auto`. |
| zenmux | Calls `https://zenmux.ai/api/v1/models` with the bearer key. `anthropic/claude-sonnet-4.5` → `inputPrice: 3`, `outputPrice: 15`, `cachedInputPrice: 0.3` (the tier that starts at 0, even when it is listed second). `vendor/free-one` → `0`, `0`. `vendor/per-second` → `inputPrice: null`, `outputPrice: null`. |
| openai | Calls `https://api.openai.com/v1/models`. Returns both ids with every price `null`, `contextWindow: null`, `modalities: ['text']`. |
| anthropic | First call `https://api.anthropic.com/v1/models?limit=1000` with headers `x-api-key` and `anthropic-version: 2026-10-21`; second call adds `&after_id=claude-opus-5-5`. Returns `claude-opus-5-5` (`contextWindow: 500000`) and `claude-haiku-5-5` (`contextWindow: null`), prices `null`. |
| google | First call `https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000` with header `x-goog-api-key`; the key is not in the URL. Second call adds `&pageToken=p2`. Returns `gemini-3-flash` (`contextWindow: 1000000`) and `gemini-3-pro`. `text-embedding-005` is left out (no `generateContent`). |
| every source, HTTP 401 with body `bad key sk-test-1234` | throws `SourceError` with message `HTTP 401`. The message does not contain the body. |
| every source, body is not JSON | throws `SourceError` with message `the answer was not JSON` |
| every source, `fetch` rejects | throws `SourceError` whose message starts with `network error` |
| openrouter, `data` is not an array | throws `SourceError` with message `the answer has no model list` |
| anthropic, `has_more` is always true | stops after 20 pages and throws `SourceError` with message `more than 20 pages` |

- [ ] **Step 3: Run it. Expect failure.**

- [ ] **Step 4: Write `src/catalog/sources/types.ts`**

The interface code above, plus:

```ts
// Longest wait for one model-list page.
const LIST_TIMEOUT_MS = 30_000
// No provider lists more than a few thousand models. 20 pages of 1000 stops a paging loop that never ends.
export const MAX_PAGES = 20

export const record = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : {})
export const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
export const positiveInt = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : null)

/** GETs a JSON document. The error message holds the status only, never the body, which can repeat the key. */
export async function getJson(fetchFn: typeof fetch, url: string, headers: Record<string, string>): Promise<unknown> {
  let res: Response
  try {
    res = await fetchFn(url, { headers, signal: AbortSignal.timeout(LIST_TIMEOUT_MS) })
  } catch (e) {
    throw new SourceError(`network error: ${e instanceof Error ? e.name : 'unknown'}`)
  }
  if (!res.ok) throw new SourceError(`HTTP ${res.status}`)
  try { return await res.json() } catch { throw new SourceError('the answer was not JSON') }
}
```

- [ ] **Step 5: Write `src/catalog/sources/openrouter.ts`**

```ts
import { getJson, positiveInt, record, SourceError, strings, type CatalogSource, type SourceModel } from './types'

const MODELS_URL = 'https://openrouter.ai/api/v1/models'

// OpenRouter prices are strings in USD per ONE token. The catalog stores USD per 1,000,000 tokens.
// Rounding to 6 decimals removes binary floating-point noise ("0.00000028" would become 0.27999999999999997).
const PRICE_DECIMALS = 1_000_000
function perMillion(v: unknown): number | null {
  if (typeof v !== 'string' || v.trim() === '') return null
  const n = Number(v)
  // Router models such as openrouter/auto list "-1". A negative price is not a price.
  if (!Number.isFinite(n) || n < 0) return null
  return Math.round(n * 1_000_000 * PRICE_DECIMALS) / PRICE_DECIMALS
}

function parse(doc: unknown): SourceModel[] {
  const data = record(doc).data
  if (!Array.isArray(data)) throw new SourceError('the answer has no model list')
  const models: SourceModel[] = []
  for (const entry of data) {
    const m = record(entry)
    const pricing = record(m.pricing)
    const inputPrice = perMillion(pricing.prompt)
    const outputPrice = perMillion(pricing.completion)
    // A model with no id or no usable price is left out. It cannot be priced, so it must not be routed.
    if (typeof m.id !== 'string' || m.id === '' || inputPrice === null || outputPrice === null) continue
    const modalities = strings(record(m.architecture).input_modalities)
    models.push({
      providerModelId: m.id, contextWindow: positiveInt(m.context_length),
      inputPrice, outputPrice, cachedInputPrice: perMillion(pricing.input_cache_read),
      modalities: modalities.length > 0 ? modalities : ['text'],
    })
  }
  return models
}

export const openrouterSource: CatalogSource = {
  provider: 'openrouter',
  async list(apiKey, fetchFn) { return parse(await getJson(fetchFn, MODELS_URL, { authorization: `Bearer ${apiKey}` })) },
}

/**
 * Prices from OpenRouter's public list, which needs no key. Used to price models of providers whose
 * own model list has no prices. Keyed by OpenRouter model id, for example "openai/gpt-5".
 */
export async function openRouterPublicPrices(fetchFn: typeof fetch): Promise<Map<string, { inputPrice: number; outputPrice: number; cachedInputPrice: number | null }>> {
  const models = parse(await getJson(fetchFn, MODELS_URL, {}))
  return new Map(models.map((m) => [m.providerModelId, { inputPrice: m.inputPrice!, outputPrice: m.outputPrice!, cachedInputPrice: m.cachedInputPrice }]))
}
```

- [ ] **Step 6: Write `src/catalog/sources/zenmux.ts`**

```ts
import { getJson, positiveInt, record, SourceError, strings, type CatalogSource } from './types'

/**
 * ZenMux lists each price as tiers by prompt size. The catalog holds one price per model, so this
 * takes the tier that starts at 0 tokens, in USD per million tokens. Larger prompts cost more than
 * the catalog says. Returns null when no such tier exists.
 */
function basePrice(tiers: unknown): number | null {
  if (!Array.isArray(tiers)) return null
  for (const t of tiers) {
    const tier = record(t)
    if (tier.unit !== 'perMTokens' || tier.currency !== 'USD') continue
    const bound = record(record(tier.conditions).prompt_tokens)
    const from = bound.gte ?? bound.gt ?? 0
    if (from !== 0 && from !== null) continue
    if (typeof tier.value === 'number' && Number.isFinite(tier.value) && tier.value >= 0) return tier.value
  }
  return null
}

export const zenmuxSource: CatalogSource = {
  provider: 'zenmux',
  async list(apiKey, fetchFn) {
    const data = record(await getJson(fetchFn, 'https://zenmux.ai/api/v1/models', { authorization: `Bearer ${apiKey}` })).data
    if (!Array.isArray(data)) throw new SourceError('the answer has no model list')
    return data.map(record).filter((m) => typeof m.id === 'string' && m.id !== '').map((m) => {
      const pricings = record(m.pricings)
      const modalities = strings(m.input_modalities)
      return {
        providerModelId: m.id as string, contextWindow: positiveInt(m.context_length),
        inputPrice: basePrice(pricings.prompt), outputPrice: basePrice(pricings.completion), cachedInputPrice: basePrice(pricings.input_cache_read),
        modalities: modalities.length > 0 ? modalities : ['text'],
      }
    })
  },
}
```

- [ ] **Step 7: Write `openai.ts`, `anthropic.ts`, `google.ts`, `index.ts`**

`openai.ts`:

```ts
import { getJson, record, SourceError, type CatalogSource } from './types'

// OpenAI's model list has ids only: no prices, no context window, no model kind. Embedding and audio
// models are listed too. They get no price, so they stay unroutable.
export const openaiSource: CatalogSource = {
  provider: 'openai',
  async list(apiKey, fetchFn) {
    const data = record(await getJson(fetchFn, 'https://api.openai.com/v1/models', { authorization: `Bearer ${apiKey}` })).data
    if (!Array.isArray(data)) throw new SourceError('the answer has no model list')
    return data.map(record).filter((m) => typeof m.id === 'string' && m.id !== '').map((m) => ({
      providerModelId: m.id as string, contextWindow: null, inputPrice: null, outputPrice: null, cachedInputPrice: null, modalities: ['text'],
    }))
  },
}
```

`anthropic.ts`:

```ts
import { getJson, MAX_PAGES, positiveInt, record, SourceError, type CatalogSource, type SourceModel } from './types'

// Same API version as providers/anthropic.ts.
const API_VERSION = '2026-10-21'

export const anthropicSource: CatalogSource = {
  provider: 'anthropic',
  async list(apiKey, fetchFn) {
    const models: SourceModel[] = []
    let after: string | null = null
    for (let page = 0; page < MAX_PAGES; page++) {
      const url = `https://api.anthropic.com/v1/models?limit=1000${after ? `&after_id=${encodeURIComponent(after)}` : ''}`
      const doc = record(await getJson(fetchFn, url, { 'x-api-key': apiKey, 'anthropic-version': API_VERSION }))
      if (!Array.isArray(doc.data)) throw new SourceError('the answer has no model list')
      for (const m of doc.data.map(record)) {
        if (typeof m.id !== 'string' || m.id === '') continue
        models.push({ providerModelId: m.id, contextWindow: positiveInt(m.max_input_tokens), inputPrice: null, outputPrice: null, cachedInputPrice: null, modalities: ['text'] })
      }
      if (doc.has_more !== true || typeof doc.last_id !== 'string') return models
      after = doc.last_id
    }
    throw new SourceError(`more than ${MAX_PAGES} pages`)
  },
}
```

`google.ts`:

```ts
import { getJson, MAX_PAGES, positiveInt, record, SourceError, strings, type CatalogSource, type SourceModel } from './types'

export const googleSource: CatalogSource = {
  provider: 'google',
  async list(apiKey, fetchFn) {
    const models: SourceModel[] = []
    let pageToken: string | null = null
    for (let page = 0; page < MAX_PAGES; page++) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`
      // The key goes in a header, not in the URL, so it cannot end up in an error message or a proxy log.
      const doc = record(await getJson(fetchFn, url, { 'x-goog-api-key': apiKey }))
      if (!Array.isArray(doc.models)) throw new SourceError('the answer has no model list')
      for (const m of doc.models.map(record)) {
        // Only models that answer chat calls. Embedding models have no generateContent method.
        if (typeof m.name !== 'string' || !strings(m.supportedGenerationMethods).includes('generateContent')) continue
        models.push({ providerModelId: m.name.replace(/^models\//, ''), contextWindow: positiveInt(m.inputTokenLimit), inputPrice: null, outputPrice: null, cachedInputPrice: null, modalities: ['text'] })
      }
      if (typeof doc.nextPageToken !== 'string' || doc.nextPageToken === '') return models
      pageToken = doc.nextPageToken
    }
    throw new SourceError(`more than ${MAX_PAGES} pages`)
  },
}
```

`index.ts`:

```ts
import { anthropicSource } from './anthropic'
import { googleSource } from './google'
import { openaiSource } from './openai'
import { openrouterSource } from './openrouter'
import type { CatalogSource } from './types'
import { zenmuxSource } from './zenmux'

/** One model-list source per provider, keyed by the same id as PROVIDERS. */
export const SOURCES: Record<string, CatalogSource> = {
  openrouter: openrouterSource, zenmux: zenmuxSource, openai: openaiSource, anthropic: anthropicSource, google: googleSource,
}
```

- [ ] **Step 8: Run all tests and the type check. Expect all pass.**

- [ ] **Step 9: Commit**

`git -C /Users/lotus/Documents/github/ai-gateway add packages/gateway && git -C /Users/lotus/Documents/github/ai-gateway commit -m "ADDS: Model list sources for five providers"`

---

### Task 8: Scores

**Files:**
- Create: `src/catalog/scores.ts`, `test/scores.test.ts`, `test/fixtures/benchmarks-openrouter.json`

**Interfaces:**
- Consumes: `blendedPrice`, `getJson`, `record`, `SourceError` (Task 7).
- Produces:
  - `estimateScores(m: { input_price: number; output_price: number; is_free: number }): { quality: number; speed: number }`
  - `ScoreFeed { id: string; attribution: string; fetch(apiKey: string, fetchFn): Promise<Map<string, number>> }` (map key: OpenRouter-style model id; value: quality 0 to 100)
  - `openRouterBenchmarks: ScoreFeed`
  - `feedKeyFor(m: { provider: string; provider_model_id: string }): string`

- [ ] **Step 1: Write the fixture** `test/fixtures/benchmarks-openrouter.json` (shape from `https://openrouter.ai/openapi.json`, schema `UnifiedBenchmarksResponse`, read 2026-11-18):

```json
{ "data": [
  { "source": "artificial-analysis", "model_permaslug": "openai/gpt-5", "display_name": "GPT-5", "intelligence_index": 71.2, "coding_index": 65.8, "agentic_index": 58.3 },
  { "source": "artificial-analysis", "model_permaslug": "vendor/huge", "display_name": "Huge", "intelligence_index": 140 },
  { "source": "artificial-analysis", "model_permaslug": "vendor/none", "display_name": "None", "intelligence_index": null },
  { "source": "openrouter", "model_permaslug": "openai/gpt-5", "benchmark_type": "gpqa_diamond", "accuracy": 0.72 }
], "meta": { "as_of": "2026-06-03T12:00:00Z", "citation": "Source: Artificial Analysis (artificialanalysis.ai) via OpenRouter (openrouter.ai/rankings).", "version": "v1" } }
```

- [ ] **Step 2: Write the failing tests** in `test/scores.test.ts`

`estimateScores` (blended price is `(3 × input + output) / 4`):

| input / output price | `is_free` | Expect `{ quality, speed }` |
|---|---|---|
| 0 / 0 | 1 | `{ 40, 60 }` |
| 0.1 / 0.4 (blended 0.175) | 0 | `{ 50, 85 }` |
| 0.5 / 0.5 (blended 0.5, the edge of a band) | 0 | `{ 60, 75 }` |
| 1 / 5 (blended 2) | 0 | `{ 72, 65 }` |
| 3 / 15 (blended 6) | 0 | `{ 82, 50 }` |
| 15 / 75 (blended 30) | 0 | `{ 90, 35 }` |
| NaN / 1 | 0 | `{ 50, 85 }` (a bad price is treated as the lowest paid band) |

`feedKeyFor`:

| Model | Expect |
|---|---|
| provider `openrouter`, id `openai/gpt-5` | `openai/gpt-5` |
| provider `openrouter`, id `vendor/small:free` | `vendor/small` |
| provider `zenmux`, id `openai/gpt-5` | `openai/gpt-5` |
| provider `openai`, id `gpt-5` | `openai/gpt-5` |
| provider `google`, id `gemini-3-flash` | `google/gemini-3-flash` |

`openRouterBenchmarks.fetch`:

| Case | Expect |
|---|---|
| fixture | Calls `https://openrouter.ai/api/v1/benchmarks?source=artificial-analysis` with the bearer key. Map is exactly `openai/gpt-5 → 71.2`, `vendor/huge → 100` (clamped). `vendor/none` and the `openrouter`-source item are left out. |
| HTTP 403 | throws `SourceError` `HTTP 403` |
| `data` missing | throws `SourceError` `the answer has no benchmark list` |

- [ ] **Step 3: Run it. Expect failure.**

- [ ] **Step 4: Write `src/catalog/scores.ts`**

```ts
import { getJson, record, SourceError } from './sources/types'
import { blendedPrice } from './tiers'

// Default scores from price, used until a feed or an admin gives a better number. They are marked
// "estimated" wherever they are shown. The rule is rough: a model that costs more is usually
// stronger and slower. Each row: models with a blended price below `below` (USD per million tokens).
const BANDS: { below: number; quality: number; speed: number }[] = [
  { below: 0.5, quality: 50, speed: 85 },
  { below: 2, quality: 60, speed: 75 },
  { below: 6, quality: 72, speed: 65 },
  { below: 20, quality: 82, speed: 50 },
  { below: Infinity, quality: 90, speed: 35 },
]
// Free models are often small, or rate-limited copies of paid models.
const FREE_SCORES = { quality: 40, speed: 60 }

export function estimateScores(m: { input_price: number; output_price: number; is_free: number }): { quality: number; speed: number } {
  if (m.is_free === 1) return FREE_SCORES
  const price = blendedPrice(m)
  const band = BANDS.find((b) => price < b.below) ?? BANDS[0]!
  return { quality: band.quality, speed: band.speed }
}

export interface ScoreFeed {
  id: string
  /** Shown next to every score that came from this feed. */
  attribution: string
  /** Quality scores from 0 to 100, keyed by OpenRouter-style model id ("openai/gpt-5"). Throws SourceError. */
  fetch(apiKey: string, fetchFn: typeof fetch): Promise<Map<string, number>>
}

/**
 * The id a feed uses for a catalog model. OpenRouter and ZenMux ids already have the form
 * "<maker>/<model>". A model bought from its maker directly gets the maker's name in front.
 * A ":free" ending names the same model at a different price.
 */
export function feedKeyFor(m: { provider: string; provider_model_id: string }): string {
  const id = m.provider_model_id.replace(/:free$/, '')
  return m.provider === 'openrouter' || m.provider === 'zenmux' ? id : `${m.provider}/${id}`
}

/**
 * Artificial Analysis intelligence index, as relayed by OpenRouter's /benchmarks endpoint.
 * Needs an OpenRouter key. The index is "higher is better"; its docs state no upper limit, so
 * values are clamped to 0..100. Off by default: see "Choices made in this plan", number 5.
 */
export const openRouterBenchmarks: ScoreFeed = {
  id: 'openrouter-benchmarks',
  attribution: 'Source: Artificial Analysis (artificialanalysis.ai) via OpenRouter',
  async fetch(apiKey, fetchFn) {
    const doc = record(await getJson(fetchFn, 'https://openrouter.ai/api/v1/benchmarks?source=artificial-analysis', { authorization: `Bearer ${apiKey}` }))
    if (!Array.isArray(doc.data)) throw new SourceError('the answer has no benchmark list')
    const scores = new Map<string, number>()
    for (const item of doc.data.map(record)) {
      if (item.source !== 'artificial-analysis' || typeof item.model_permaslug !== 'string') continue
      const index = item.intelligence_index
      if (typeof index !== 'number' || !Number.isFinite(index)) continue
      scores.set(item.model_permaslug, Math.min(100, Math.max(0, index)))
    }
    return scores
  },
}

export const SCORE_FEEDS: Record<string, ScoreFeed> = { 'openrouter-benchmarks': openRouterBenchmarks }
```

- [ ] **Step 5: Run all tests and the type check. Expect all pass.**

- [ ] **Step 6: Commit**

`git -C /Users/lotus/Documents/github/ai-gateway add packages/gateway && git -C /Users/lotus/Documents/github/ai-gateway commit -m "ADDS: Score estimates from price and an optional quality feed"`

---

### Task 9: Catalog sync and admin functions

**Files:**
- Create: `src/catalog/sync.ts`, `src/catalog/admin.ts`, `scripts/sync-catalog.ts`, `test/sync.test.ts`, `test/catalog-admin.test.ts`
- Modify: `packages/gateway/package.json` (script `"sync": "tsx scripts/sync-catalog.ts"`)

**Interfaces:**
- Consumes: `SOURCES`, `openRouterPublicPrices` (Task 7), `estimateScores`, `SCORE_FEEDS`, `feedKeyFor` (Task 8), `usableKeys` (Task 4), `getSetting`, `setSetting`, `SyncReport` (Task 1), `decryptSecret`.
- Produces:
  - `CATALOG_SYNC_INTERVAL_MS = 6 * 60 * 60 * 1000` (Plan 3's `runJobs()` uses it)
  - `syncCatalog(deps: SyncDeps, sources?: Record<string, CatalogSource>): Promise<SyncReport>` with `SyncDeps = Pick<Deps, 'db' | 'masterKey' | 'fetch' | 'now'>`
  - In `catalog/admin.ts`, each throwing `AdminInputError` (a plain `Error` subclass with a message a person can act on) on bad input:
    - `setModelStatus(db, id, status: 'active' | 'pending' | 'retired')`
    - `setModelScores(db, id, { quality?: number | null; speed?: number | null })` (`null` removes the admin value and puts the estimate back)
    - `setModelPrice(db, id, { inputPrice: number; outputPrice: number; cachedInputPrice?: number | null })`
    - `setTierSetting(db, { namespace: string; tier: string; pinnedModel: string | null; fallbackModels: string[] }, now)`
    - `setThresholds(db, t: Thresholds, now)`, `setAutoApprove(db, provider: string, on: boolean, now)`, `setScoreFeed(db, feed: 'off' | 'openrouter-benchmarks', now)`

- [ ] **Step 1: Write the failing tests** in `test/sync.test.ts`

Each test builds `deps` with `makeDeps()`, inserts provider keys with `encryptSecret`, and passes its own `sources` object of fake `CatalogSource`s to `syncCatalog`, so no fetch fixture is needed except where noted. `src(models)` is a fake source that returns `models`. `m(id, over)` builds a `SourceModel` with `inputPrice: 1, outputPrice: 5, cachedInputPrice: null, contextWindow: 1000, modalities: ['text']`.

| Case | Setup | Expect |
|---|---|---|
| new models enter as pending | key for `openrouter`; source returns `a`, `b` | two rows, ids `openrouter/a`, `openrouter/b`, `status: 'pending'`, `first_seen` = now, `price_source: 'provider'`, `quality: 72`, `speed: 65` (blended price 2), both score sources `estimated`, `modalities: '["text"]'`, `is_free: 0`; report `openrouter: { ok: true, added: 2, updated: 0, retired: 0 }` |
| a free model | source returns `f` with prices 0, 0 | `is_free: 1`, `quality: 40`, `speed: 60` |
| auto-approve | setting `catalog.auto_approve` = `{ openrouter: true }` | new rows are `active` |
| a provider with no key is skipped | sources for `openrouter` and `openai`, key only for `openrouter` | no `openai` rows; report has no `openai` entry; the `openai` source was not called |
| a provider with only a retired key is skipped | `openai` key with status `retired` | same as above |
| the key is decrypted and passed | source records its `apiKey` argument | it equals the plain key |
| a price change updates the row and keeps its status | row `openrouter/a` active at 1/5; source returns `a` at 3/15 | prices 3/15, `status: 'active'`, `first_seen` unchanged, `quality: 82`, `speed: 50`, report `updated: 1` |
| no change means no update | second sync with the same data | report `added: 0, updated: 0, retired: 0` |
| an admin price is kept | row with `price_source: 'admin'` at 9/9; source returns 1/5 | prices stay 9/9 |
| admin scores are kept | row with `quality: 99, quality_source: 'admin'`, `speed_source: 'estimated'`; source price puts it in another band | `quality` stays 99; `speed` follows the new band |
| a model the provider dropped is retired | rows `a`, `b` active; source returns `a` only | `b` is `retired`; report `retired: 1` |
| a retired model that comes back is pending again | row `b` retired; source returns `b` | `b` is `pending` (or `active` with auto-approve) |
| a failed list retires nothing (Review Focus 2) | rows `a`, `b` active; source throws `SourceError('HTTP 500')` | both stay `active`; report `openrouter: { ok: false, added: 0, updated: 0, retired: 0, error: 'HTTP 500' }` |
| an empty list retires nothing | source returns `[]` | both stay `active`; report `ok: false`, `error: 'the provider returned no models'` |
| a source that throws a plain Error | source throws `new Error('boom sk-or-test-key-1234')` | report `error: 'unexpected error'`; the key text is nowhere in the saved report |
| one provider failing does not stop the others | `openrouter` throws, `zenmux` returns `z` | `zenmux/z` exists |
| a model with no price is not routable | key for `openai`; source returns `gpt-x` with prices `null`; fake `fetch` for the public OpenRouter list has no `openai/gpt-x` | row `openai/gpt-x`: `price_source: 'none'`, prices 0/0, `is_free: 0`, `status: 'pending'` even with auto-approve on |
| a price is filled from the public OpenRouter list | source returns `gpt-5` with prices `null`; public list has `openai/gpt-5` at 2/8 | row prices 2/8, `price_source: 'openrouter'` |
| the public list is fetched once, and only when needed | two no-price providers; then a run with `openrouter` only | one fetch of the public list in the first run, none in the second |
| the public list failing is not fatal | public list fetch returns 500 | no-price models are stored with `price_source: 'none'`; report for that provider `ok: true` |
| a price found later upgrades the row | row `price_source: 'none'`; next sync finds a price | prices set, `price_source: 'openrouter'`, status unchanged (`pending`) |
| an odd source value is refused | source returns a model with `inputPrice: -1`, one with `inputPrice: Infinity`, one with `providerModelId: ''` | none of the three is stored |
| the same id twice in one list | source returns `a` twice | one row, no error |
| the feed is off by default | fake `fetch` would throw for the benchmarks URL | no fetch; `scoreFeed: null` in the report |
| the feed sets quality only | setting `scores.feed` = `openrouter-benchmarks`; fetch returns the Task 8 fixture; catalog has `openrouter/openai/gpt-5` and `openai/gpt-5` | both rows `quality: 71.2`, `quality_source: 'feed'`; `speed_source: 'estimated'`; report `scoreFeed: { ok: true, matched: 2 }` |
| the feed does not overwrite an admin score | one of those rows has `quality_source: 'admin'` | its quality is unchanged |
| a model the feed dropped goes back to an estimate | row `quality_source: 'feed'`; feed no longer lists it | `quality_source: 'estimated'`, quality from its price band |
| the feed is on but there is no OpenRouter key | no `openrouter` key | `scoreFeed: { ok: false, matched: 0, error: 'the feed needs an OpenRouter key' }`; the sync still succeeds |
| the feed fails | benchmarks fetch returns 403 | `scoreFeed: { ok: false, matched: 0, error: 'HTTP 403' }`; existing feed scores are kept |
| the report is saved | any run | `getSetting(db, 'catalog.last_sync')` equals the returned report |
| 250 new models in one run | source returns 250 models | 250 rows (the insert is done in batches) |

- [ ] **Step 2: Write the failing tests** in `test/catalog-admin.test.ts`

| Function | Input | Expect |
|---|---|---|
| `setModelStatus` | known id, `active` | row is `active` |
| | unknown id | `AdminInputError` `No model with id "x".` |
| | model with `price_source: 'none'`, `active` | `AdminInputError` `Set a price for this model before you approve it.` |
| `setModelScores` | `{ quality: 88 }` | `quality: 88`, `quality_source: 'admin'`; speed and its source unchanged |
| | `{ speed: 101 }`, `{ quality: -1 }`, `{ quality: NaN }` | `AdminInputError` `A score is a number from 0 to 100.` |
| | `{ quality: null }` on a row with an admin quality | quality is the estimate for its price, `quality_source: 'estimated'` |
| | `{}` | no change, no error |
| `setModelPrice` | `{ inputPrice: 2, outputPrice: 8 }` on a `none` row | prices set, `cached_input_price: null`, `price_source: 'admin'`, `is_free: 0` |
| | `{ inputPrice: 0, outputPrice: 0 }` | `is_free: 1` |
| | a negative, `NaN`, or `Infinity` price | `AdminInputError` `A price is a number of USD per million tokens, 0 or more.` |
| `setTierSetting` | `{ namespace: '*', tier: 'smartest', pinnedModel: 'openrouter/x/a', fallbackModels: ['openrouter/x/b'] }` | one row with `fallback_models: '["openrouter/x/b"]'`; a second call replaces it |
| | `tier: 'best'` | `AdminInputError` `Unknown tier "best".` |
| | `namespace: 'billing.x'` that is not registered | `AdminInputError` `Namespace "billing.x" is not registered.` |
| | `pinnedModel` or a fallback id not in the catalog | `AdminInputError` `No model with id "…".` |
| | tier `free` with a pinned model that is not free | `AdminInputError` `Only a free model can be pinned on the free tier.` |
| | more than 2 fallback models | `AdminInputError` `A tier has at most 2 fallback models.` |
| | `pinnedModel: null, fallbackModels: []` | the row is deleted |
| `setThresholds` | `{ fastCheapMinSpeed: 80, fastSmartMinSpeed: 60, fastSmartMinQuality: 75 }` | saved; `readThresholds` returns it |
| | a field missing, or outside 0 to 100 | `AdminInputError` `A threshold is a number from 0 to 100.` |
| `setAutoApprove` | `('openrouter', true)` then `('openai', true)` then `('openrouter', false)` | setting is `{ openai: true }` |
| | provider `nope` | `AdminInputError` `Unknown provider "nope".` |
| `setScoreFeed` | `'openrouter-benchmarks'`, then `'off'` | saved each time |
| | `'other'` | `AdminInputError` `Unknown score feed "other".` |

- [ ] **Step 3: Run them. Expect failures.**

- [ ] **Step 4: Write `src/catalog/sync.ts`**

```ts
import type { CatalogModelRow, ModelStatus } from '../db/types'
import type { Deps } from '../pipeline'
import { usableKeys } from '../routing'
import { getSetting, setSetting, type SyncProviderReport, type SyncReport } from '../settings'
import { decryptSecret } from '../vault'
import { estimateScores, feedKeyFor, SCORE_FEEDS } from './scores'
import { SOURCES } from './sources'
import { openRouterPublicPrices } from './sources/openrouter'
import { SourceError, type CatalogSource, type SourceModel } from './sources/types'

// The brief, section 4.1: every 6 hours by default.
export const CATALOG_SYNC_INTERVAL_MS = 6 * 60 * 60 * 1000

// Rows per INSERT. A catalog row has 17 columns. 100 rows stay far below the parameter limit of
// SQLite (32,766) and Postgres (65,535).
const INSERT_BATCH = 100

export type SyncDeps = Pick<Deps, 'db' | 'masterKey' | 'fetch' | 'now'>
type Prices = { inputPrice: number; outputPrice: number; cachedInputPrice: number | null }

const price = (v: number | null): v is number => v !== null && Number.isFinite(v) && v >= 0
/** A message that is safe to store. Only SourceError messages are known to hold no key. */
const safe = (e: unknown) => (e instanceof SourceError ? e.message : 'unexpected error')

/**
 * Pulls each provider's model list and updates the catalog.
 * - Only providers with a usable key are asked.
 * - New models are `pending`, or `active` when auto-approve is on for the provider and a price is known.
 * - Models a provider no longer lists become `retired`. A failed or empty list retires nothing.
 * - Admin prices and admin scores are never overwritten.
 */
export async function syncCatalog(deps: SyncDeps, sources: Record<string, CatalogSource> = SOURCES): Promise<SyncReport> {
  const now = deps.now()
  const keys = await usableKeys(deps.db, now)
  const autoApprove = await getSetting(deps.db, 'catalog.auto_approve')
  const report: SyncReport = { time: now, providers: {}, scoreFeed: null }

  // 1. Ask every provider that has a key.
  const lists = new Map<string, SourceModel[]>()
  for (const [provider, source] of Object.entries(sources)) {
    const key = keys.get(provider)
    if (!key) continue
    const entry: SyncProviderReport = { ok: false, added: 0, updated: 0, retired: 0 }
    report.providers[provider] = entry
    try {
      const listed = await source.list(await decryptSecret(deps.masterKey, key), deps.fetch)
      const byId = new Map<string, SourceModel>()
      for (const m of listed) {
        const pricesOk = (m.inputPrice === null && m.outputPrice === null) || (price(m.inputPrice) && price(m.outputPrice))
        if (typeof m.providerModelId === 'string' && m.providerModelId !== '' && pricesOk) byId.set(m.providerModelId, m)
      }
      if (byId.size === 0) { entry.error = 'the provider returned no models'; continue }
      lists.set(provider, [...byId.values()])
      entry.ok = true
    } catch (e) {
      entry.error = safe(e)
    }
  }

  // 2. Some providers list no prices. Look those models up in OpenRouter's public list, once.
  let publicPrices = new Map<string, Prices>()
  if ([...lists.values()].some((models) => models.some((m) => m.inputPrice === null))) {
    try { publicPrices = await openRouterPublicPrices(deps.fetch) } catch { /* the models are stored with no price */ }
  }

  // 3. Merge each list into the catalog.
  for (const [provider, models] of lists) {
    const entry = report.providers[provider]!
    const existing = new Map((await deps.db.selectFrom('catalog_models').selectAll().where('provider', '=', provider).execute()).map((r) => [r.provider_model_id, r]))
    const inserts: CatalogModelRow[] = []
    for (const m of models) {
      const own: Prices | null = price(m.inputPrice) && price(m.outputPrice)
        ? { inputPrice: m.inputPrice, outputPrice: m.outputPrice, cachedInputPrice: price(m.cachedInputPrice) ? m.cachedInputPrice : null }
        : null
      const found = own ?? publicPrices.get(`${provider}/${m.providerModelId}`) ?? null
      const priceSource = own ? 'provider' : found ? 'openrouter' : 'none'
      const fresh: ModelStatus = autoApprove[provider] === true && found !== null ? 'active' : 'pending'
      const row = existing.get(m.providerModelId)
      if (!row) {
        const prices = { input_price: found?.inputPrice ?? 0, output_price: found?.outputPrice ?? 0 }
        const is_free = found !== null && found.inputPrice === 0 && found.outputPrice === 0 ? 1 : 0
        inserts.push({
          id: `${provider}/${m.providerModelId}`, provider, provider_model_id: m.providerModelId,
          context_window: m.contextWindow, ...prices, cached_input_price: found?.cachedInputPrice ?? null,
          modalities: JSON.stringify(m.modalities), is_free, first_seen: now, status: fresh,
          ...estimateScores({ ...prices, is_free }), quality_source: 'estimated', speed_source: 'estimated', price_source: priceSource,
        })
        continue
      }
      const next: Partial<CatalogModelRow> = {}
      // An admin price is kept. A row that has a price keeps it when the provider stops listing one.
      if (row.price_source !== 'admin' && found !== null) {
        const is_free = found.inputPrice === 0 && found.outputPrice === 0 ? 1 : 0
        if (row.input_price !== found.inputPrice || row.output_price !== found.outputPrice || row.cached_input_price !== found.cachedInputPrice || row.price_source !== priceSource || row.is_free !== is_free) {
          Object.assign(next, { input_price: found.inputPrice, output_price: found.outputPrice, cached_input_price: found.cachedInputPrice, price_source: priceSource, is_free })
        }
      }
      if (row.context_window !== m.contextWindow && m.contextWindow !== null) next.context_window = m.contextWindow
      const modalities = JSON.stringify(m.modalities)
      if (row.modalities !== modalities) next.modalities = modalities
      if (row.status === 'retired') next.status = fresh
      if (Object.keys(next).length > 0) {
        await deps.db.updateTable('catalog_models').set(next).where('id', '=', row.id).execute()
        entry.updated++
      }
    }
    for (let i = 0; i < inserts.length; i += INSERT_BATCH) {
      await deps.db.insertInto('catalog_models').values(inserts.slice(i, i + INSERT_BATCH)).execute()
    }
    entry.added = inserts.length
    const listed = new Set(models.map((m) => m.providerModelId))
    const gone = [...existing.values()].filter((r) => r.status !== 'retired' && !listed.has(r.provider_model_id)).map((r) => r.id)
    if (gone.length > 0) {
      await deps.db.updateTable('catalog_models').set({ status: 'retired' }).where('id', 'in', gone).execute()
      entry.retired = gone.length
    }
  }

  // 4. Scores. Feed quality first when the feed is on, then estimates for every score no admin or feed has set.
  let feedScores: Map<string, number> | null = null
  const feedId = await getSetting(deps.db, 'scores.feed')
  const feed = feedId === 'off' ? undefined : SCORE_FEEDS[feedId]
  if (feed) {
    const key = keys.get('openrouter')
    if (!key) report.scoreFeed = { ok: false, matched: 0, error: 'the feed needs an OpenRouter key' }
    else {
      try {
        feedScores = await feed.fetch(await decryptSecret(deps.masterKey, key), deps.fetch)
        report.scoreFeed = { ok: true, matched: 0 }
      } catch (e) {
        report.scoreFeed = { ok: false, matched: 0, error: safe(e) }
      }
    }
  }
  for (const row of await deps.db.selectFrom('catalog_models').selectAll().where('status', '!=', 'retired').execute()) {
    const estimate = estimateScores(row)
    const next: Partial<CatalogModelRow> = {}
    if (row.quality_source !== 'admin') {
      const fromFeed = feedScores?.get(feedKeyFor(row))
      if (fromFeed !== undefined) {
        if (report.scoreFeed) report.scoreFeed.matched++
        if (row.quality !== fromFeed || row.quality_source !== 'feed') Object.assign(next, { quality: fromFeed, quality_source: 'feed' })
      } else if (row.quality_source === 'feed' && feedScores === null) {
        // The feed is off or failed this run. Keep the last feed score.
      } else if (row.quality !== estimate.quality || row.quality_source !== 'estimated') {
        Object.assign(next, { quality: estimate.quality, quality_source: 'estimated' })
      }
    }
    if (row.speed_source !== 'admin' && (row.speed !== estimate.speed || row.speed_source !== 'estimated')) {
      Object.assign(next, { speed: estimate.speed, speed_source: 'estimated' })
    }
    if (Object.keys(next).length > 0) await deps.db.updateTable('catalog_models').set(next).where('id', '=', row.id).execute()
  }

  await setSetting(deps.db, 'catalog.last_sync', report, now)
  return report
}
```

Note for the test "a model the feed dropped goes back to an estimate": the feed ran and did not list the model, so `feedScores` is a map without it and the third branch applies. With the feed turned off, a row keeps its last feed score; `setScoreFeed(db, 'off', now)` in Step 5 resets those rows.

- [ ] **Step 5: Write `src/catalog/admin.ts`**

Each function validates, then writes. Use the exact messages from the Step 2 table. Rules not visible in the table:

- `AdminInputError` is `class AdminInputError extends Error { constructor(m: string) { super(m); this.name = 'AdminInputError' } }`.
- `setModelScores` with a number sets the value and the matching source column to `admin`. With `null` it sets the value from `estimateScores(row)` and the source to `estimated`. A key that is `undefined` is left alone.
- `setModelPrice` sets `price_source: 'admin'` and `is_free` (1 when both prices are 0). It does not change `status`.
- `setTierSetting` checks, in this order: tier is in `TIERS`; namespace is `GLOBAL_NAMESPACE` or a registered namespace; at most `MAX_FALLBACKS` fallback ids; every named id exists in `catalog_models`; on tier `free`, every named model has `is_free === 1` (message for a fallback: `Only a free model can be a fallback on the free tier.`). A retired or pending model may be named: routing skips it until it is active. Write with `insertInto('tier_settings')...onConflict((oc) => oc.columns(['namespace', 'tier']).doUpdateSet(...))`. `fallback_models` is `null` when the list is empty.
- `setAutoApprove` accepts a provider only when `Object.hasOwn(SOURCES, provider)`. Turning it off deletes the key from the saved object.
- `setScoreFeed(db, 'off', now)` also runs: `UPDATE catalog_models SET quality_source = 'estimated'` for rows with `quality_source = 'feed'`, then sets each of those rows' `quality` from `estimateScores(row)`. Reason: a feed score must not stay in use after the admin turns the feed off.

- [ ] **Step 6: Write `scripts/sync-catalog.ts`**

```ts
import { syncCatalog } from '../src/catalog/sync'
import { readConfig } from '../src/config'
import { migrate } from '../src/db/migrate'
import { openPostgres, openSqlite } from '../src/db/open'
import { envMasterKey } from '../src/vault'

// Runs one catalog sync and prints the report. Plan 3 schedules the same function every 6 hours.
const config = readConfig(process.env)
if (!config.ok) { console.error(config.message); process.exit(1) }
const isPostgres = /^postgres(ql)?:/.test(config.databaseUrl)
const db = isPostgres ? openPostgres(config.databaseUrl) : openSqlite(config.databaseUrl.replace(/^sqlite:/, ''))
await migrate(db, isPostgres ? 'postgres' : 'sqlite')
const report = await syncCatalog({ db, masterKey: await envMasterKey(config.masterKey), fetch, now: () => Date.now() })
for (const [provider, r] of Object.entries(report.providers)) {
  console.log(r.ok ? `${provider}: ${r.added} added, ${r.updated} updated, ${r.retired} retired` : `${provider}: failed (${r.error})`)
}
if (report.scoreFeed) console.log(report.scoreFeed.ok ? `score feed: ${report.scoreFeed.matched} models matched` : `score feed: failed (${report.scoreFeed.error})`)
if (Object.keys(report.providers).length === 0) console.log('No provider has a usable key. Nothing was synced.')
await db.destroy()
```

Match the field names of `readConfig`'s return value and the way `src/server.ts` opens the database. If they differ from the lines above, follow `src/server.ts`.

- [ ] **Step 7: Run all tests and the type check. Expect all pass,** then once on Postgres.

- [ ] **Step 8: Commit**

`git -C /Users/lotus/Documents/github/ai-gateway add packages/gateway && git -C /Users/lotus/Documents/github/ai-gateway commit -m "ADDS: Catalog sync and the admin functions for models and tiers"`

---

### Task 10: Discovery endpoints and the live check

**Files:**
- Create: `src/discovery.ts`, `test/discovery.test.ts`
- Modify: `src/app.ts`, `test/app.test.ts`, `scripts/fake-provider.ts`, `scripts/dev-seed.ts`, `docs/superpowers/plans/2026-11-18-plan-1-notes.md` (mark the Plan 2 items done), `src/pipeline.ts` (fix hints only)

**Interfaces:**
- Consumes: `authenticate`, `usableKeys`, `usableModels`, `tierPlan` (Task 4), `TIERS`.
- Produces:
  - `listModels(deps, authorization): Promise<Response>`
  - `listTiers(deps, authorization, namespace: string | undefined): Promise<Response>`
  - Routes `GET /v1/models`, `GET /v1/tiers`

Answer shapes:

```jsonc
// GET /v1/models   (the outer shape is the OpenAI list format, so OpenAI SDKs can read it)
{ "object": "list", "data": [ {
    "id": "openrouter/anthropic/claude-haiku-5.5", "object": "model", "owned_by": "openrouter",
    "provider": "openrouter", "context_window": 200000,
    "input_price": 1, "output_price": 5, "cached_input_price": 0.1, "is_free": false,
    "modalities": ["text"],
    "quality": 70, "quality_source": "estimated", "speed": 80, "speed_source": "estimated",
    "can_pin": true } ] }

// GET /v1/tiers?namespace=billing.invoice-summary
{ "namespace": "billing.invoice-summary", "tiers": [
    { "tier": "free", "model": null, "fallbacks": [] },
    { "tier": "cheapest", "model": "openrouter/anthropic/claude-haiku-5.5", "fallbacks": ["openrouter/anthropic/claude-opus-5.5"] } ] }
```

Rules:
- Both need a gateway token. Token errors use the normal error JSON and status. No log row is written: these are not AI calls.
- `/v1/models` lists the models from `usableModels` for the token, sorted by id. `can_pin` is `false` for a token that has `allowedTiers` and no `allowedModels` (Plan 1 decision 7), else `true`. For such a token the list holds only the models its allowed tiers route to now (the pick and fallbacks of each allowed tier, for the global settings), so it never shows a model the token cannot reach.
- `/v1/tiers` lists every tier the token may use, in the order of `TIERS`. `namespace` is optional. Given, it must match the namespace pattern, be registered, and be allowed for the token, else `envelope_invalid`, `namespace_not_registered`, or `token_scope_denied`. Not given, the answer uses the global settings and `"namespace": null`.

- [ ] **Step 1: Write the failing tests** in `test/discovery.test.ts` (call `createApp(deps).request(...)`)

| Case | Expect |
|---|---|
| `/v1/models` with no token | 401 `token_invalid` |
| `/v1/models` with the seeded token | 200; `object: 'list'`; two entries sorted by id; the first equals the full shape above for the seeded haiku model, with `modalities` as an array and `is_free` as a boolean |
| a `pending` model, a model with `price_source: 'none'`, and a model of a provider with no key | none is listed |
| token with `allowedModels: [opus id]` | one entry, `can_pin: true` |
| token with `allowedTiers: ['cheapest']`, no model list | entries are the `cheapest` pick and its fallbacks only, each `can_pin: false` |
| no row is added to `call_logs` | count is 0 after both calls |
| `/v1/tiers` with the seeded token | 200; `namespace: null`; five entries in `TIERS` order; `free` has `model: null, fallbacks: []`; `smartest` has `model` = opus id, `fallbacks` = [haiku id] |
| `/v1/tiers?namespace=billing.invoice-summary` after `setTierSetting` pins haiku on `smartest` for that namespace | `smartest.model` is the haiku id; without the query it is still opus |
| `/v1/tiers?namespace=sales.x` (not registered) | 400 `namespace_not_registered` |
| `/v1/tiers?namespace=Bad Name` | 400 `envelope_invalid` |
| `/v1/tiers?namespace=hr.x` (registered, token allows `billing.*`) | 403 `token_scope_denied` |
| token with `allowedTiers: ['cheapest', 'free']` | two entries: `free`, `cheapest` |
| expired token | 401 `token_expired` |
| `POST /v1/models` | 404 `not_found` |

- [ ] **Step 2: Run it. Expect failure.**

- [ ] **Step 3: Write `src/discovery.ts`**

```ts
import { TIERS } from './catalog/tiers'
import type { CatalogModelRow } from './db/types'
import { NAMESPACE_PATTERN } from './envelope'
import { describeError, errorBody, fail, GatewayError } from './errors'
import type { Deps } from './pipeline'
import { GLOBAL_NAMESPACE, tierPlan, usableKeys, usableModels } from './routing'
import { authenticate, namespaceAllowed, type AuthedToken } from './tokens'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

/** Runs a discovery handler and turns a GatewayError into the normal error answer. */
async function answer(run: () => Promise<Response>): Promise<Response> {
  try {
    return await run()
  } catch (e) {
    if (e instanceof GatewayError) return json(errorBody(e), e.status)
    console.error(`gateway: internal error in discovery. ${describeError(e)}`)
    const err = fail('internal_error', 'The gateway hit an internal error.', 'Try again. If it keeps failing, tell an admin.')
    return json(errorBody(err), err.status)
  }
}

function modalities(text: string): string[] {
  try { const v: unknown = JSON.parse(text); return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [] } catch { return [] }
}

async function usableFor(deps: Deps, token: AuthedToken): Promise<CatalogModelRow[]> {
  const now = deps.now()
  return usableModels(deps.db, deps.providers, token, await usableKeys(deps.db, now))
}

export function listModels(deps: Deps, authorization: string | undefined): Promise<Response> {
  return answer(async () => {
    const token = await authenticate(deps.db, authorization, deps.now())
    let models = await usableFor(deps, token)
    // A token limited to tiers cannot name a model. Show it only the models its tiers route to now.
    const canPin = token.allowedTiers === null || token.allowedModels !== null
    if (!canPin) {
      const reachable = new Map<string, CatalogModelRow>()
      for (const tier of TIERS) {
        if (!token.allowedTiers!.includes(tier)) continue
        for (const m of await tierPlan(deps.db, models, tier, GLOBAL_NAMESPACE)) reachable.set(m.id, m)
      }
      models = [...reachable.values()]
    }
    models.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    return json({
      object: 'list',
      data: models.map((m) => ({
        id: m.id, object: 'model', owned_by: m.provider, provider: m.provider, context_window: m.context_window,
        input_price: m.input_price, output_price: m.output_price, cached_input_price: m.cached_input_price, is_free: m.is_free === 1,
        modalities: modalities(m.modalities),
        quality: m.quality, quality_source: m.quality_source, speed: m.speed, speed_source: m.speed_source,
        can_pin: canPin,
      })),
    })
  })
}

export function listTiers(deps: Deps, authorization: string | undefined, namespace: string | undefined): Promise<Response> {
  return answer(async () => {
    const token = await authenticate(deps.db, authorization, deps.now())
    if (namespace !== undefined) {
      if (!NAMESPACE_PATTERN.test(namespace)) throw fail('envelope_invalid', 'The namespace query value is not a valid namespace.', 'Use a dotted name such as billing.invoice-summary.')
      const ns = await deps.db.selectFrom('namespaces').select('name').where('name', '=', namespace).executeTakeFirst()
      if (!ns) throw fail('namespace_not_registered', `Namespace "${namespace}" is not registered.`, 'Ask an admin to register it.')
      if (!namespaceAllowed(token.allowedNamespaces, namespace)) throw fail('token_scope_denied', `This token may not use namespace "${namespace}".`, `Allowed namespaces: ${token.allowedNamespaces.join(', ') || 'none'}.`)
    }
    const usable = await usableFor(deps, token)
    const tiers = []
    for (const tier of TIERS) {
      if (token.allowedTiers !== null && !token.allowedTiers.includes(tier)) continue
      const [pick, ...fallbacks] = await tierPlan(deps.db, usable, tier, namespace ?? GLOBAL_NAMESPACE)
      tiers.push({ tier, model: pick?.id ?? null, fallbacks: fallbacks.map((m) => m.id) })
    }
    return json({ namespace: namespace ?? null, tiers })
  })
}
```

`NAMESPACE_PATTERN` is the namespace regular expression in `src/envelope.ts`. Export it under that name if it is not exported yet. Do not write a second copy of the pattern.

In `src/app.ts` add, before `app.onError`:

```ts
  app.get('/v1/models', (c) => listModels(deps, c.req.header('authorization')))
  app.get('/v1/tiers', (c) => listTiers(deps, c.req.header('authorization'), c.req.query('namespace')))
```

Change the `notFound` fix text to: `Use POST /v1/run, POST /v1/chat/completions, GET /v1/models, or GET /v1/tiers.`

- [ ] **Step 4: Fix two fix hints in `src/pipeline.ts`** that name pages which do not exist yet (Plan 1 notes): the `namespace_not_registered` fix becomes `Ask an admin to register '<name>'.` and the `no_model_available` fix becomes `Call GET /v1/tiers to see which tiers have a model. Ask an admin to add a provider key and approve models.` Update the Plan 1 tests that check those texts.

- [ ] **Step 5: Make the fake provider able to fail**

In `scripts/fake-provider.ts`, at the top of the `/v1/chat/completions` handler:

```ts
  // Model names that start with "fail-" return HTTP 500. They let a person see fallback work.
  if (model.startsWith('fail-')) return c.json({ error: { message: 'fake provider failure' } }, 500)
```

Add a model list, in OpenRouter's shape, so `pnpm sync` can run against the fake provider:

```ts
app.get('/v1/models', (c) => c.json({ data: [
  { id: 'fake/echo', context_length: 8000, architecture: { input_modalities: ['text'] }, pricing: { prompt: '0.000001', completion: '0.000002' } },
  { id: 'fail-always', context_length: 8000, architecture: { input_modalities: ['text'] }, pricing: { prompt: '0.0000001', completion: '0.0000001' } },
] }))
```

In `scripts/dev-seed.ts`, seed both models as `active` (`openrouter/fake/echo` at 1/2 and `openrouter/fail-always` at 0.1/0.1, so `cheapest` picks the failing one first). Keep the file's existing guard (flag and `sqlite:` URL).

- [ ] **Step 6: Run all tests and the type check. Expect all pass,** then once on Postgres.

- [ ] **Step 7: Live check against the fake provider**

Port 8787 on this machine is used by another program. Use 8788. In three terminals, from `packages/gateway`, with a throwaway `GW_MASTER_KEY` and `DATABASE_URL=sqlite:./dev-check.db`:

1. `pnpm exec tsx scripts/fake-provider.ts`
2. `GW_DEV_FAKE_PROVIDER=1 pnpm exec tsx scripts/dev-seed.ts` (prints a token), then `GW_DEV_FAKE_PROVIDER=1 PORT=8788 pnpm dev`
3. The checks. Each must match:

| Command | Expect |
|---|---|
| `curl -s localhost:8788/v1/tiers -H "authorization: Bearer $T"` | `cheapest` has `model: "openrouter/fail-always"` and `fallbacks: ["openrouter/fake/echo"]` |
| `curl -s localhost:8788/v1/models -H "authorization: Bearer $T"` | two models, `object: "list"` |
| `POST /v1/run` with tier `cheapest` | HTTP 200, `model: "openrouter/fake/echo"`, header `x-gw-model: openrouter/fake/echo` |
| `sqlite3 dev-check.db "select status, attempt_count, attempts from call_logs order by time desc limit 1"` | `ok`, `2`, first attempt status 500, second 200 |
| `POST /v1/chat/completions` with `stream: true`, header `X-GW-Tier: cheapest` | the stream text arrives; the newest log row has `attempt_count` 2 and `status` `ok` |
| `POST /v1/run` with `model: "openrouter/fail-always"` | HTTP 502 `provider_error`; log row `attempt_count` 1 |

Delete `dev-check.db` and its `-wal` and `-shm` files after the check. Write the six results into the notes file.

- [ ] **Step 8: Update the notes**

In `docs/superpowers/plans/2026-11-18-plan-1-notes.md`, under "Must fix in Plan 2", mark each item done with the task that did it. Add a file `docs/superpowers/plans/2026-11-18-plan-2-notes.md` with: the decisions made during the build (same format as the Plan 1 notes), the live check results, and these open items for later plans:

- Plan 3: call `syncCatalog` from `runJobs()` every `CATALOG_SYNC_INTERVAL_MS`.
- Plan 5: admin API and screens over `catalog/admin.ts`; show `quality_source`, `speed_source`, `price_source`, the feed attribution text, and the last sync report.
- Plan 7: one real call per provider to confirm the three unverified choices (9, 10, and Anthropic's `x-api-key` header with version `2026-10-21`); document choices 1 to 13 in `DECISIONS.md`; document in `docs/adding-a-provider.md` how to add an adapter and a source.

- [ ] **Step 9: Commit**

`git -C /Users/lotus/Documents/github/ai-gateway add packages/gateway docs && git -C /Users/lotus/Documents/github/ai-gateway commit -m "ADDS: Model and tier discovery endpoints"`

---

## Done when

- `pnpm --filter @ai-gateway/gateway test` passes on SQLite, and with `TEST_DATABASE_URL` set on Postgres.
- `pnpm --filter @ai-gateway/gateway typecheck` is clean.
- The six live checks in Task 10 match.
- Every item under "Must fix in Plan 2" in the Plan 1 notes is done or moved to a named later plan.
