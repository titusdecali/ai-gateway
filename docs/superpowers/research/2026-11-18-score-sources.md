# Score sources for gateway `quality` and `speed` (research, 2026-11-18)

Scope: read-only research from official pages. "Not stated" means the official page did not say. No key was used. The OpenAPI files were downloaded without a key.

## Summary table

| Source | Documented API | Free key | Quality | Speed (tok/s) | TTFT | OpenRouter id match | Open-source use with user's own key |
|---|---|---|---|---|---|---|---|
| Artificial Analysis (AA) direct | Yes, v2 | Yes, 100 req / 24 h, `/free` endpoint only | Yes | Yes | Yes | No, fuzzy | Internal use yes; bundling or redistributing no |
| OpenRouter `/benchmarks` | Yes, v1 | Key needed; price of key not stated | Yes (AA indexes, relayed) | No | No | Yes, exact | Attribution required; storage terms not stated |
| OpenRouter `/models/{author}/{slug}/endpoints` | Yes | Key needed for the numbers | No | Yes, per provider endpoint | Yes, per provider endpoint | Yes, exact | Not stated |
| Arena (ex-LMArena) | No API. HF dataset only | No key | Yes (Elo-style rating) | No | No | No, fuzzy | Dataset CC-BY-4.0; site terms ban scraping |
| Epoch AI hub | CSV zip, no stable schema doc | No key | Yes (per benchmark) | No | No | No | CC-BY-4.0 with credit |

---

## 1. Artificial Analysis (artificialanalysis.ai)

**Documented API:** yes.
- Overview docs: https://artificialanalysis.ai/data-api/docs
- OpenAPI 3.1 spec (title "Artificial Analysis API", version "2.0"): https://artificialanalysis.ai/api/v2/openapi
- Older reference page (mostly CritPt only): https://artificialanalysis.ai/api-reference

**Base URL:** `https://artificialanalysis.ai/api/v2` (https://artificialanalysis.ai/data-api/docs)

**Endpoints** (all GET; spec at https://artificialanalysis.ai/api/v2/openapi):
- `/api/v2/language/models/free` (Free-shape list, paginated)
- `/api/v2/language/models` (Pro-shape list, 403 on Free keys)
- `/api/v2/language/models/{slug}` (one model)
- `/api/v2/language/models/{slug}/performance`
- `/api/v2/language/providers`, `/api/v2/language/providers/{slug}` (provider level, Commercial only)

The v1 API (`/api/data/v1/*`) "returns `410 Gone` from December 16, 2026." (https://artificialanalysis.ai/data-api/docs)

**Auth:**
- "Send your API key in the `x-api-key` header. There's no OAuth or request signing for the API." (https://artificialanalysis.ai/data-api/docs)
- Get a key: create an account, then "API key management" (https://artificialanalysis.ai/api-key-management-redirect).
- Free tier is stated. The `/free` model list is "Free-shape response (public subset of fields)". The standard non-`/free` routes are Pro+ and "return `403` to Free API keys" (spec intro, https://artificialanalysis.ai/api/v2/openapi).
- Pro price: not stated on the pages read.

**Rate limits** (https://artificialanalysis.ai/data-api/docs): Free 100 requests per window, Pro 500. "Quotas run on a fixed 24-hour window that starts with your first request." Headers `X-AA-Tier`, `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`; 429 adds `Retry-After`. Quota is shared by all keys of one user or organisation.

**JSON shape of one entry** (copied from the spec example for `GET /api/v2/language/models/free`, trimmed; https://artificialanalysis.ai/api/v2/openapi):

```json
{
  "tier": "free",
  "intelligence_index_version": 5,
  "pagination": { "page": 1, "page_size": 200, "total_pages": 2, "has_more": true },
  "data": [{
    "id": "cd684ea4-b475-4269-b001-d469d06d8a7a",
    "name": "GLM-5.3 (Max)",
    "slug": "glm-5-3",
    "release_date": "2026-08-18",
    "model_creator": { "id": "67437eb6-7dc1-4e93-befd-22c8b8ec2065", "name": "Z AI" },
    "evaluations": {
      "artificial_analysis_intelligence_index": 31.7,
      "artificial_analysis_coding_index": null,
      "artificial_analysis_agentic_index": null
    },
    "pricing": { "price_1m_input_tokens": 1.4, "price_1m_output_tokens": 4.4 },
    "performance": {
      "median_output_tokens_per_second": 80.07,
      "median_time_to_first_token_seconds": 2.22,
      "median_time_to_first_answer_token_seconds": 27.19,
      "median_end_to_end_response_time_seconds": 33.44
    },
    "performance_v3": {
      "mean_output_tokens_per_second": 62.36,
      "mean_time_to_first_token_seconds": 3.45,
      "mean_time_to_first_answer_token_seconds": 79.11
    }
  }]
}
```

(The example also lists six capability indexes and `artificial_analysis_intelligence_index_cost`; omitted here.)

**Field map:**
- Model identifier: `id` (UUID), `slug` (example `glm-5-3`), `name` (example `GLM-5.3 (Max)`), `model_creator.name` (example `Z AI`). The example shows no creator slug.
- Quality: `evaluations.artificial_analysis_intelligence_index`. Example value 31.7. A 0-100 scale is **not stated** for this field. The docs say it is "a composite score, and what goes into it evolves"; current version "v5.0.1". Coding and agentic indexes "are always null" on the free shape.
- Speed: `performance.median_output_tokens_per_second` (older field) and `performance_v3.mean_output_tokens_per_second`.
- Time to first token: `performance.median_time_to_first_token_seconds` and `performance_v3.mean_time_to_first_token_seconds`.
- Nulls: "Nulls mean 'not measured' or 'not applicable'. They never mean zero."
- Deprecation: from December 10, 2026 the older `performance` fields "return `null`" and `performance_v3` replaces them. Use `performance_v3` in new code. (https://artificialanalysis.ai/data-api/docs)

**Matching to OpenRouter ids:** no OpenRouter id and no creator slug in the entry. `slug` (`glm-5-3`) does not equal the OpenRouter style (`z-ai/glm-5.3`). Fuzzy matching on name plus creator is required. Reasoning variants appear as separate rows (the name has a suffix such as "(Max)"), so one OpenRouter id can map to several AA rows. The docs recommend model and creator IDs as the stable keys and say slugs and names may change (paraphrase, shortened page text).

**Terms:**
- "Use of the API requires attribution across all tiers. When you display or share API data, credit Artificial Analysis as the source. A visible byline or footer link is sufficient." (https://artificialanalysis.ai/data-api/docs)
- The Data Platform Terms (https://artificialanalysiscdn.com/legal/ProDataPlatformTerms.pdf, read as text) say: customers at all tiers may "use Data for Internal Use" (section 2.3). They also say these terms govern "the Artificial Analysis API on the free tier" (intro).
- Not allowed (section 2.4): "Embed or otherwise make raw Data available through any customer-facing product, API, dashboard, or service", and "Distribute, transfer, sell, sublicense, or otherwise make raw Data files available to any third party."
- Not allowed (section 2.5): use of the Data to "develop, operate, or improve any product or service made available to third parties whose primary purpose is benchmarking, ranking, comparison, competitive intelligence, or model/provider selection guidance, without Company's prior written consent."
- Credentials: "Each Pro subscription is licensed to one (1) named individual. Credentials shall not be shared" (section 2.2).
- Meaning for the gateway: the user calls AA with the user's own key and stores numbers in the user's own database for the user's own routing. That fits "Internal Use". The gateway repo must not ship an AA snapshot, and must not expose raw AA numbers to third parties through the gateway's own API or UI. Whether a self-hosted gateway counts as "model/provider selection guidance" under 2.5 is a legal reading. It is not stated. Ask AA before relying on it.
- Attribution wording: "Source: Artificial Analysis (artificialanalysis.ai)" with a hyperlink where feasible (section 5.1).

**Stability:** versioned path (`/api/v2/`). "Field names use `snake_case`. We keep the wire format stable: fields are deprecated, not renamed." Dated deprecations are given (above). Index versions: "Scores are best interpreted within the same major version." (https://artificialanalysis.ai/data-api/docs)

---

## 2. OpenRouter

**Models list `GET https://openrouter.ai/api/v1/models`** (https://openrouter.ai/docs/api-reference/list-available-models, OpenAPI at https://openrouter.ai/openapi.json): fields include `id`, `canonical_slug`, `name`, `pricing`. No throughput, latency, or ranking field was found in the entries shown. Auth is optional for this call. Rate limit: not stated on the page.

### 2a. Per-provider speed: `GET /api/v1/models/{author}/{slug}/endpoints`

Fields `latency_last_30m` and `throughput_last_30m` exist on each endpoint (OpenAPI schema `PublicEndpoint`, https://openrouter.ai/openapi.json).
- `throughput_last_30m`: "Throughput percentiles in tokens per second over the last 30 minutes ... pN is the speed that N% of requests reached or exceeded, so p90 is lower than p50. Only visible when authenticated with an API key or cookie; returns null for unauthenticated requests."
- `latency_last_30m`: "Latency percentiles in milliseconds over the last 30 minutes. Latency measures time to first token." Same auth note.
- Spec example (trimmed): `{"model_id":"openai/gpt-4","provider_name":"OpenAI","tag":"openai","latency_last_30m":{"p50":0.25,"p75":0.35,"p90":0.48,"p99":0.85},"throughput_last_30m":{"p50":45.2,"p75":38.5,"p90":28.3,"p99":15.1},"uptime_last_30m":99.5,"status":0}`. The example latency values (0.25) do not look like milliseconds; the unit in the example conflicts with the description.
- Identifier: `model_id` is the OpenRouter id (`openai/gpt-4`). Exact match.
- The result is one entry per provider, so the gateway must pick one (for example the best p50 or the median). The window is 30 minutes, so values move. Rate limit for this endpoint: not stated. Free key: not stated.

### 2b. Quality: `GET https://openrouter.ai/api/v1/benchmarks`

Docs: https://openrouter.ai/docs/client-sdks/typescript/sdks/benchmarks/README.md (and the OpenAPI spec above).
- Description: "Unified benchmark endpoint aggregates scores from multiple benchmark sources (Artificial Analysis, Design Arena, and OpenRouter's own tau-bench, GPQA, web-search evals)."
- "Authenticate any valid OpenRouter API key. Rate-limited 30 requests/minute per key 500 requests/day per account." (page text was shortened; numbers as shown)
- Query: `source=artificial-analysis`, `task_type=coding|intelligence|agentic|search`, `max_results`.
- Entry for source `artificial-analysis` (spec example):

```json
{
  "source": "artificial-analysis",
  "model_permaslug": "openai/gpt-4o",
  "display_name": "GPT-4o",
  "intelligence_index": 71.2,
  "coding_index": 65.8,
  "agentic_index": 58.3,
  "pricing": { "prompt": "0.0000025", "completion": "0.00001" }
}
```
- Meta: `{"as_of":"2026-06-03T12:00:00Z","citation":"Source: Artificial Analysis (artificialanalysis.ai) via OpenRouter (openrouter.ai/rankings).","source":"artificial-analysis","source_url":"https://artificialanalysis.ai","version":"v1"}`.
- `model_permaslug` is described as "Stable OpenRouter model identifier." It lines up with OpenRouter ids. No fuzzy matching. (Permaslugs can carry a date suffix, for example `openai/gpt-4o-2024-05-13` appears in the rankings dataset; whether `/benchmarks` ever returns a dated form is not stated.)
- Scale of `intelligence_index`: "Higher is better"; 0-100 not stated.
- Attribution: `meta.citation` is described as "Required attribution when republishing this data". The README says: "attribute Artificial Analysis if you republish them."
- No speed or TTFT fields. Only `avg_latency_per_task_ms` exists, and only on OpenRouter's own search benchmark items.
- Versioning: `meta.version` enum is `v1`. No breaking-change policy found. The OpenRouter overview page has no versioning or deprecation statement (https://openrouter.ai/docs/api-reference/overview).

**Auth for all of the above:** bearer token, `Authorization: Bearer <OPENROUTER_API_KEY>` (https://openrouter.ai/docs/api-reference/overview). `/benchmarks` requires a key. Whether creating a key is free, and whether a free key with no credits can call `/benchmarks`: not stated.

**Terms:** Whether a user may store these numbers in their own database: not stated on the pages read. OpenRouter's terms of service were not read. The only stated duty is attribution to Artificial Analysis. The AA Data Platform Terms (section 1 above) apply to the underlying data; whether they bind users of the relayed copy: not stated.

**Rankings:** `/datasets/rankings-daily` gives daily token totals for the top 50 models (usage, not quality). Same auth and limits as `/benchmarks`. There is no quality ranking endpoint beyond `/benchmarks`.

---

## 3. Arena (formerly LMArena / LMSYS Chatbot Arena)

- `lmarena.ai` now redirects to `arena.ai` (observed: `https://lmarena.ai/` returns 403 and lands on `https://arena.ai/`; terms redirect to https://help.arena.ai/articles/5629909088-terms-of-use).
- **Official API:** none found. The terms page has no API language.
- **Official downloadable dataset:** Hugging Face `lmarena-ai/leaderboard-dataset` (https://huggingface.co/datasets/lmarena-ai/leaderboard-dataset). Card: "Historical snapshots of the Arena leaderboard." License line: "License: cc-by-4.0". Parquet, splits `full` and `latest`, 23 configs (`text`, `vision`, `webdev`, ...). Update cadence: not stated (latest publish date seen on the page: 2026-11-15).
- No key needed for HF public datasets. HF also serves a documented JSON route (datasets-server `first-rows`); a call to it returned this row for config `text`, split `latest`:

```json
{"model_name":"Gemini 4 Carbon (High)","organization":"google","license":"Proprietary","rating":1538.38,"rating_lower":1528.82,"rating_upper":1547.93,"variance":23.77,"vote_count":4273.0,"rank":1.0,"category":"overall","leaderboard_publish_date":"2026-11-11"}
```
- Fields: identifier is `model_name` (display name, no slug). Quality is `rating` (Elo-style, about 1000-1600, not 0-100; scale not defined on the card). Speed and TTFT: none.
- Match to OpenRouter ids: fuzzy only (display name plus `organization`).
- **Terms of use** (https://help.arena.ai/articles/5629909088-terms-of-use, dated 2026-02-23), section 5, users must not "access the Services through programmatic or automated means or automatically query the Services" and must not "scrape, extract, or download data". This governs the website, not the CC-BY dataset on Hugging Face. No sentence found on how the dataset may be used beyond its CC-BY licence. Attribution for citing results: not stated in the terms; CC-BY-4.0 requires credit.
- Stability: no versioning statement. Config names and columns differ between arenas (agent configs use `score`, not `rating`).

---

## 4. Other sources (max three)

### 4a. Epoch AI benchmarking hub
- Page: https://epoch.ai/benchmarks/use-this-data. Download: `https://epoch.ai/data/benchmark_data.zip` ("ZIP, Updated Nov. 18, 2026").
- No REST API. A Python client `epochai` exists (https://github.com/epoch-research/epochai-python/), reading "via Airtable API". It needs no key stated; no stability or rate-limit statement.
- File names, columns, model identifiers: not stated on the page. Speed and latency: not mentioned. Not usable for `speed`, and no OpenRouter ids.
- Licence: "Creative Commons Attribution license" (CC BY 4.0). "Epoch AI's data is free to use, distribute, and reproduce provided the source and authors are credited" (https://epoch.ai/benchmarks). External data in the hub "retains its original licensing".
- This is the cleanest licence of the group (it allows bundling), but it is per-benchmark data with no schema contract.

### 4b. LiveBench
- Not recommended. The README gives no hosted results URL and no data API (https://github.com/LiveBench/LiveBench). The HF `livebench/model_judgment` dataset holds per-question rows (60,372 rows; 195 models; timestamps up to about April 2025), so it is stale and needs your own aggregation. Licence on the HF page: not stated. Release named in the README: 2025-04-25.

### 4c. Hugging Face and Vellum
- Not listed. No documented API found for current LLM speed or quality numbers on the pages checked. Only Arena and LiveBench datasets on HF were checked. Vellum was not checked.

---

## Matching ids to `provider/model` form

- OpenRouter `/benchmarks` (`model_permaslug`) and OpenRouter `/endpoints` (`model_id`): exact.
- AA direct: needs a mapping table or fuzzy match (name plus creator, strip variant suffix such as "(Max)"). Let the user override matches in config.
- Arena and Epoch: fuzzy only.

## Recommendation

1. Default adapter: OpenRouter. Quality from `GET /api/v1/benchmarks?source=artificial-analysis` (`intelligence_index`, exact id match); speed and TTFT from `GET /api/v1/models/{author}/{slug}/endpoints` (`throughput_last_30m`, `latency_last_30m`). The user already has an OpenRouter key, so no extra account is needed.
2. Show "Source: Artificial Analysis (artificialanalysis.ai) via OpenRouter" wherever scores are displayed. Do not bundle a snapshot in the repo.
3. Fallback with no OpenRouter key: AA direct `/api/v2/language/models/free` with the user's own AA key (100 req/day; use `performance_v3`; fuzzy id map). With no key at all: Epoch AI CSV (CC-BY) for quality only, and neutral speed defaults.
4. Before release, confirm in writing with AA and OpenRouter that the user-key, own-database, self-hosted routing use is allowed (AA terms 2.4 and 2.5; OpenRouter terms not read).

## Not confirmed from official pages
- Whether a 0-100 scale applies to the AA or OpenRouter intelligence index (only example values seen: 31.7, 71.2).
- OpenRouter: terms on storing or caching `/benchmarks` data; whether key creation or a zero-credit key is free; rate limits for `/models` and `/endpoints`; unit of the `latency_last_30m` example (description says ms, example values look like seconds); any breaking-change policy.
- AA: Pro price; whether a self-hosted gateway falls under the section 2.5 "model/provider selection guidance" ban; creator slug field (not in the example).
- Arena: any official API, update cadence of the dataset, and whether the website terms restrict use of the CC-BY dataset.
- Epoch: CSV file names, columns, and model identifier format inside the zip (zip not opened).
- Vellum and Hugging Face leaderboards other than the Arena dataset were not checked.
