# Budgets, caps, and alerts

A **cap** stops calls when spend or call count reaches a limit. An **alert** sends an email when it does, and stops nothing. Both read the gateway's own call log. A third kind, **unusual-usage alerts**, watches for spend far above the usual.

## Read this first: what the numbers cannot do

These are limits of how the gateway counts. Plan around them.

1. **A cap counts recorded spend only.** Calls still running when a cap is reached are not counted. Spend can pass a cap by the cost of the calls in flight.
2. **Some spend is unknown and not counted.** A failed attempt that may have been billed before a fallback worked, and a stream that failed or that the caller left (it records $0 or the input only). Caps and alerts can undercount by these amounts. Your provider's invoice is the true figure.
3. **Windows are calendar windows in UTC.** A day cap resets at 00:00 UTC. A month cap resets on the 1st at 00:00 UTC.
4. **Unusual-usage alerts start late.** A namespace or actor needs two earlier weeks of its own history for the same hour. A new one gets no unusual-usage alert for about two weeks.
5. **Log retention cannot go under 32 days.** A month cap needs the whole current month, and unusual usage needs four weeks.
6. **The model list shows capped models.** `GET /v1/models` and `GET /v1/tiers` list a model whose provider or model cap is reached. Calls are routed past it.

Because of 1 and 2, set caps with some room under the real limit you must not pass, and set a cap at the provider too.

## Caps on a token

A token can carry a daily and a monthly cap in USD. When the token's recorded spend in the window reaches the cap, its calls get `budget_exceeded` (HTTP 429).

Set them when you make the token. See "Gateway tokens" in [configuration.md](configuration.md): `dailyCapUsd` and `monthlyCapUsd`.

## Cap and alert rules

A rule has a scope, a metric, a window, and a threshold.

| Field | Values |
|---|---|
| `kind` | `cap` stops calls. `alert` sends an email. |
| `scopeType` | `all` (the whole business), `namespace`, `actor` (one token's actor), `owner` (a person and their agents), `provider`, `model` |
| `scopeValue` | The name or id. `null` for `all`. See below for `*`. |
| `metric` | `spend` (USD) or `calls`. Calls that were rejected before reaching a provider are not counted. |
| `window` | `hour`, `day`, or `month` |
| `threshold` | A number above 0. For `calls`, a whole number. |
| `recipients` | Up to 20 email addresses. |
| `notifyOwner` | `true` also emails the owner. With `actor` and `owner` scopes, a rule can have this and no recipient. |

How the scope works:

- A `namespace` value such as `billing` covers `billing` and everything under it (`billing.invoice-summary`).
- The value `*` means "each one on its own". A `namespace` rule with `*` checks each exact namespace name separately. Child spend is not counted twice.
- An `owner` scope covers the owner's agents and the owner's own calls.
- A `provider` or `model` cap removes those models from routing. The call moves to another model. It is blocked only when no model is left.

Make a rule. This one emails finance when the whole business passes $50 in a day:

```
curl -X POST https://gateway.example.com/admin/api/alert-rules \
  -H "Authorization: Bearer gws_..." -H "Content-Type: application/json" \
  -d '{
    "name": "Whole business over $50 a day", "kind": "alert",
    "scopeType": "all", "scopeValue": null, "metric": "spend", "window": "day",
    "threshold": 50, "recipients": ["finance@example.com"], "notifyOwner": false
  }'
```

Expected: `{"ok":true,"id":"..."}`. A rule with no recipient and `notifyOwner: false` is refused with "A rule needs at least one recipient or notify owner."

A cap looks the same with `"kind": "cap"`. Once the namespace `dev.test` has reached its hour cap of 2 calls, the next call gets:

```json
{ "error": { "code": "budget_exceeded", "message": "The hour budget for namespace \"dev.test\" is used up.", "fix": "It resets at 2026-11-18T17:00:00Z. An admin can raise the cap." } }
```

The error names the cap and its reset time. It never states an amount. When caps remove every model for a call, the error names the cap that removed the call's first choice. A cap error comes before `model_not_allowed`.

Other calls: `GET /admin/api/alert-rules`, `PATCH /admin/api/alert-rules/<id>` (any of the fields above), `DELETE /admin/api/alert-rules/<id>`, and `GET /admin/api/alert-events` for the history. Turning a rule off clears its state.

A cap rule with a threshold of 0 or less, or with no scope value where one is needed, is skipped. It never blocks every call.

## What an alert email does

- One email per breach per window. A rule that stays over its limit sends no reminders.
- A "Cleared" email follows when the value is back under the limit, and it describes the window that ended. A new window that is already over sends a new breach email and no "Cleared" email.
- Breach emails for one rule and scope keep a gap of one hour.
- A `*` rule sends at most 10 single emails per run, then one summary email.
- A failed breach email is tried again on every run (every 5 minutes). A failed "Cleared" or unusual-usage email is not tried again. The history row records the failure.
- Money shows two decimals, or enough decimals to read an amount under one cent.
- The email links to the Calls page, filtered to the window and the scope.

Alert checks run every 5 minutes. They need an email sender. See "Environment variables" in [configuration.md](configuration.md). With no sender, the history still records each breach, with `emailed: false`.

## Unusual-usage alerts

Each hour, the gateway checks the last complete UTC hour for each namespace and each actor. It compares the spend with the same hour of the week over the last 4 weeks (at least 2 weeks are needed). It emails when the spend is both:

- above the average of those hours plus `multiplier` times their spread (standard deviation). The default multiplier is 3.
- above `floorUsd`. The default is $5.

The email goes to every admin, and to the owner when the actor is an agent.

Change them on the Alerts page, or:

```
curl -X PUT https://gateway.example.com/admin/api/unusual \
  -H "Authorization: Bearer gws_..." -H "Content-Type: application/json" \
  -d '{"enabled":true,"multiplier":3,"floorUsd":5}'
```

With flat history (almost no spread), any rise over the floor can alert. Raise the floor or the multiplier if the alerts are too frequent.

## Log retention

The daily job deletes call logs older than the retention period. The default is 400 days. The shortest allowed is 32 days. Set it with `PUT /admin/api/settings/retention` and a body like `{"days":90}`.

## Check a rule works

1. Make a cap with a low threshold, for example `"metric": "calls", "window": "hour", "threshold": 2`, on a test namespace.
2. Send three calls on that namespace.
3. The third answers 429 `budget_exceeded`.
4. Delete the rule.

The cost of the gateway's own rule checks is logged under the namespace `gateway.rules`, so it counts in `all`-scope rules. An alert rule can watch that namespace.
