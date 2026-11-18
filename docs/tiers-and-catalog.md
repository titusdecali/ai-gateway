# Tiers and the model catalog

A caller asks for a tier, such as `fast-cheap`. The gateway picks a model from its catalog and falls back to the next one if the provider fails. This page says how the catalog is built, how each tier picks, and how an admin changes the choice.

## The catalog

The catalog is the list of models the gateway may use. A sync fills it from each provider that has a key. The sync runs every 6 hours, and an admin can run it at once ("Sync now" on the Models page, or `POST /admin/api/sync`).

Each model has a status, a price (USD per million input tokens and per million output tokens), a context window, and a quality score and a speed score from 0 to 100.

- **New models start `pending`.** A pending model is never used. An admin sets it to `active` on the Models page. With auto-approve on for a provider (Sync settings, or `PUT /admin/api/sync/auto-approve`), a new model with a known price becomes `active` at once.
- **A model with no price is never used.** The gateway cannot count its cost. Some providers (OpenAI, Anthropic, Google) list models without prices. For those, the sync looks the model up in OpenRouter's public price list under the id `<provider>/<model>`. A match gives the price (`price_source` is `openrouter`). With no match, the model waits as `pending` until an admin sets a price.
- **A model the provider stops listing becomes `retired`.** An admin can set only `active` or `pending`. To block a model, set it to `pending`.
- **Bad prices are refused.** A negative or non-finite price, such as the `-1` that OpenRouter lists for its router models, does not enter the catalog.
- **A price of 0 and 0 makes the model free.** It can then be used on the `free` tier. Check a free model before you trust it.

An admin can set a model's price and its scores by hand. A sync never overwrites a value an admin set.

### Where the scores come from

Quality and speed are rough numbers. Each one is marked with its source wherever it is shown:

| Source | Meaning |
|---|---|
| `estimated` | Worked out from the price. A model that costs more is assumed to be stronger and slower. This is the default and it is rough. |
| `feed` | From a public benchmark feed. Turn it on with the "Score feed" setting (`openrouter-benchmarks`). It is off by default. A feed that returns no scores counts as failed, and old feed scores stay. |
| `admin` | Set by hand. |

Scores decide which models fit `fast-cheap`, `fast-smart`, and the order in `smartest`. If you rely on those tiers, replace the estimates with feed or admin scores for the models you use.

## The five tiers

"Blended price" is the price of a typical call: three parts input price and one part output price.

| Tier | Models that fit | Order |
|---|---|---|
| `free` | Models with price 0 and 0 | Highest quality first |
| `cheapest` | All usable models | Lowest blended price first. A tie goes to higher quality. |
| `fast-cheap` | Speed at least 70 | Lowest blended price first |
| `fast-smart` | Speed at least 60 and quality at least 75 | Highest quality first |
| `smartest` | All usable models | Highest quality first |

A model is usable when it is `active`, has a price, has a working provider key, is allowed by the token, and is not blocked by a provider or model cap. The first model in the order is the pick. The next two are the fallbacks. A call tries at most three models.

An admin can change the two speed numbers and the quality number (Tiers page, or `PUT /admin/api/tiers/thresholds`).

## Look at what a tier picks

```
curl "https://gateway.example.com/v1/tiers?namespace=billing.invoice-summary" -H "Authorization: Bearer gw_..."
```

Expected:

```json
{
  "namespace": "billing.invoice-summary",
  "tiers": [
    { "tier": "free", "model": null, "fallbacks": [] },
    { "tier": "cheapest", "model": "fake/fail-always", "fallbacks": ["fake/echo"] },
    { "tier": "fast-cheap", "model": "fake/fail-always", "fallbacks": ["fake/echo"] },
    { "tier": "fast-smart", "model": null, "fallbacks": [] },
    { "tier": "smartest", "model": "fake/echo", "fallbacks": ["fake/fail-always"] }
  ]
}
```

A tier with `model: null` has no usable model. A call on that tier fails with `no_model_available`. If the namespace is left out, the answer uses the settings that apply to every namespace.

```
curl https://gateway.example.com/v1/models -H "Authorization: Bearer gw_..."
```

This lists each usable model with its price, scores, score sources, and `can_pin`. A token limited to tiers sees only the models its tiers reach now, and `can_pin` is false for it.

## Pin a model or choose the fallbacks

An admin can set, for one tier, a pinned model and up to two fallback models. The setting applies to every namespace (`"namespace": "*"`) or to one exact namespace. A setting for an exact namespace replaces the global setting as a whole.

```
curl -X PUT https://gateway.example.com/admin/api/tiers/setting \
  -H "Authorization: Bearer gws_..." -H "Content-Type: application/json" \
  -d '{"namespace":"*","tier":"cheapest","pinnedModel":"fake/echo","fallbackModels":["fake/fail-always"]}'
```

Expected: `{"ok":true}`. Then `GET /v1/tiers` shows `fake/echo` as the pick for `cheapest`.

Rules for a setting:

- The pinned and fallback models are used as set. They are not checked against the tier's speed or quality numbers.
- The order is: the pinned model, else the tier's first model; then the fallbacks you listed; then the rest of the tier's order.
- On the `free` tier, only free models count.
- Send `pinnedModel: null` and an empty list to remove a setting.

## What happens when a model fails

For a call with a `tier`, the gateway tries the pick first. It tries the next model when the provider answers with a server error, a rate limit (429), a timeout, or an answer it cannot use. It does not try the next model when the provider says the request itself is wrong, or when the answer was good.

A call with a pinned `model` has no fallback.

The log row of the call lists every attempt: model, provider, status. An attempt that may have been billed before it failed is marked `mayHaveBilled`. Its cost is not added to the call's cost, because the gateway does not know it. See [budgets-and-alerts.md](budgets-and-alerts.md).

Models from the Anthropic adapter take text only. A call with tools, images, or `response_format` skips an Anthropic model and tries the next one. If no model in the tier can serve the call, the answer is `provider_error` with "No model in this tier supports this request."

## When the answer says no model

| Symptom | Likely cause |
|---|---|
| `no_model_available` for every tier | No provider key, or the sync has not run, or every model is `pending`. |
| `no_model_available` for `free` | No model has a price of 0 and 0. |
| `no_model_available` for `fast-smart` | No model has both speed 60 and quality 75. Lower the numbers, or set scores. |
| `budget_exceeded` | A cap removed the models. The message names the cap and its reset time. |
| `model_not_allowed` | The call pinned a model that is not available to this token. |
