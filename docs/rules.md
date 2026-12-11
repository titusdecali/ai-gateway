# Content rules

The rule block checks each request before it goes to a provider. A rule can stop the call (`block`) or mark it (`flag`) so an admin can review it. The block is off until an admin turns it on. It is a safety net with known gaps, listed below. It is not a guarantee.

## Read this first: what rules cannot do

1. **Rules check the request, not the model's answer.**
2. **Rules read message text only.** They do not read tool definitions, tool call arguments, images, files, the `purpose` field, or `metadata`.
3. **Token counts are estimates.** The gateway divides the number of characters by 4.
4. **A deny pattern reads the first 200,000 characters of the prompt and the last 200,000.** Text in the middle of a longer prompt is not checked by a pattern. A slow pattern slows every call in its scope, and the gateway cannot stop it. Test patterns before you save them.
5. **The card detector reads one number at a time.** A card number followed by another number after a single space reads as one longer number and is missed.
6. **The credential detector matches shapes.** It can match a string that is not a real key. It does not know every provider's key shape.
7. **A judge model can be wrong, and text in the prompt can try to steer it.** The chat judge wraps the prompt in marker lines with a random token and tells the model to treat it as data. The Jev judge has no such split. Start each judged rule as `flag`, read the hits, and only then switch it to `block`.
8. **An unsure judge answer never blocks a call.** It flags it.
9. **With no judge model set at all, judged rules are skipped.** The call is flagged `judge_not_configured`. A judge model that is set but cannot be used (retired, its provider has no usable key, the key cannot be read, or its provider or model cap is reached) counts as a judge failure: the "on failure" setting decides, flag or block.
10. **A long prompt is cut for the judge** to its newest messages. System messages are kept. The hit says `truncated`.
11. **Judge calls cost money.** Each is logged under the namespace `gateway.rules`, with the caller as actor. It counts toward spend for token, actor, owner, provider, and whole-business caps and alerts. It does **not** count toward a cap or alert scoped to the caller's own namespace (for example `sales`), because the row is under `gateway.rules`. A judge call respects provider and model caps: a capped judge counts as a judge failure. The judge is asked only after the call's `request_id` is reserved, so a repeated id does not pay for a judge. A call the rule block rejects frees its id again.

No judge model has been called in a real run of this release. See `docs/first-real-run.md`.

## Turn the block on

```
curl -X PUT https://gateway.example.com/admin/api/rules/enabled \
  -H "Authorization: Bearer gws_..." -H "Content-Type: application/json" -d '{"enabled":true}'
```

Expected: `{"ok":true}`. With the block off, no rule runs and the log holds no rule data.

## Rule kinds

| `kind` | `settings` | What it matches |
|---|---|---|
| `allow_models` | `{ "models": ["id", ...] }` | Removes every model not on the list from the call's choices. |
| `deny_models` | `{ "models": ["id", ...] }` | Removes the listed models from the call's choices. |
| `max_input_tokens` | `{ "limit": 20000 }` | Estimated input tokens above the limit. |
| `max_output_tokens` | `{ "limit": 2000 }` | A requested output above the limit. A call that sets no limit gets the lowest limit in scope, so leaving the field out does not skip the rule. |
| `deny_pattern` | `{ "pattern": "project\\s+phoenix", "flags": "i" }` | Text that matches the regular expression. Flags: `i`, `m`, `s`, `u`, each at most once. |
| `detect_card` | `{}` | A payment card number. |
| `detect_api_key` | `{}` | Text shaped like an API key or credential. |
| `require_purpose` | `{}` | A call with no `purpose`. |
| `judged` | `{ "rule": "Does the text name a customer?" }` | A judge model answers the question about the prompt. Up to 500 characters. |

Model rules change the list of models the gateway may try. The call is blocked only when no model is left.

Fields common to every rule: `name` (up to 100 characters), `enabled`, `scopeNamespace` (`null` for every call, or a namespace such as `billing` that covers `billing` and below), and `action` (`block` or `flag`). Namespaces that start with `gateway` are reserved and cannot be a scope.

## Make a rule

```
curl -X POST https://gateway.example.com/admin/api/rules \
  -H "Authorization: Bearer gws_..." -H "Content-Type: application/json" \
  -d '{
    "name": "No project names", "enabled": true, "scopeNamespace": null,
    "kind": "deny_pattern", "settings": { "pattern": "project\\s+phoenix", "flags": "i" },
    "action": "block"
  }'
```

Expected: `{"ok":true,"id":"..."}`. A call whose text matches now gets, with status 403:

```json
{ "error": { "code": "rule_blocked", "message": "Blocked by rule 'No project names'", "fix": "Change the request, or ask an admin about this rule at /admin/rules" } }
```

The message names the rule by the name an admin gave it. It never repeats the matched text.

Rules run in order (`position`). The first rule that blocks names the error. A fixed rule that blocks stops the check before the judge is asked, so a blocked call costs no judge call. Move a rule with `POST /admin/api/rules/<id>/move`. Change one with `PATCH /admin/api/rules/<id>`. Delete one with `DELETE /admin/api/rules/<id>`. A rule whose stored settings cannot be read does not match.

## Try rules before you rely on them

`POST /admin/api/rules/test` runs a sample request through the rules, with the block on or off. It writes no log row for the sample. A judge call it makes is logged, because it costs money.

```
curl -X POST https://gateway.example.com/admin/api/rules/test \
  -H "Authorization: Bearer gws_..." -H "Content-Type: application/json" \
  -d '{"namespace":"dev.test","model":"fake/echo","purpose":null,"maxOutputTokens":null,
       "messages":[{"role":"user","content":"my card is 4242 4242 4242 4242"}]}'
```

With a `detect_card` rule in scope, expected:

```json
{ "hits": [{ "rule_id": "30b6000c-571b-4f23-bed5-c72deba375bd", "kind": "detect_card", "action": "block" }], "blockedBy": "30b6000c-571b-4f23-bed5-c72deba375bd", "ms": 1 }
```

With no rule that matches, `hits` is empty and `blockedBy` is `null`.

## The judge

A `judged` rule asks a model a yes or no question about the prompt. Set the judge on the Rules page, or `PUT /admin/api/rules/judge`:

| Field | Meaning |
|---|---|
| `adapter` | `chat` (default): any catalog model that accepts the OpenAI chat format with `response_format`. `jev`: a second adapter. |
| `model` | The catalog id of the judge model. No model is set by default. The gateway does not spend money on a model nobody chose. |
| `secondModel` | Asked when the first fails or its answer cannot be read. |
| `low`, `high` | The unsure band. A yes-probability between them counts as unsure. Default 0.35 and 0.65. |
| `timeoutMs` | Longest wait for the judge. Default 2000. |
| `onFailure` | `flag` (default) lets the call through and marks it. `block` stops it with "the rule check could not run". |

A direct Anthropic model cannot be the chat judge, because the Anthropic adapter does not take `response_format`. Use the same model through OpenRouter.

## Review the hits

A log row of a flagged or blocked call keeps the rule id, kind, action, and the judge's number. It never keeps the matched text, the pattern, or the judge's rule text. On the Calls page, the "flagged" filter lists calls with hits. A blocked call has status `rejected` and `error_code` `rule_blocked`.
