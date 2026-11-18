# Backend review: rules, CLI sign-in, local usage, vault, Workers and D1, shutdown, the `gw` tool and the two helpers

Read-only review, 2026-11-19. No file in the repo was changed.

**What I read (all of it):**
- `packages/gateway/src`: `rules/` (types, admin, text, fixed, detect, run, judge/*), the `runRules` part of `pipeline.ts`, `admin/cli-login.ts`, `admin/local-usage.ts`, `admin/routes-cli.ts`, `admin/session.ts`, `vault.ts`, `vault-kms.ts`, `vault-rotate.ts`, `worker.ts`, `db/d1.ts`, `db/migrate-d1.ts`, `db/migrate.ts`, `db/open.ts`, `shutdown.ts`, `app.ts`, `vercel.ts`, `boot.ts`.
- `packages/cli/src`, `packages/sdk-ts/src`, `packages/sdk-py/src`.
- Also, to check call paths: `envelope.ts`, `routing.ts`, the `IN (...)` call sites, `admin/access.ts` (`updateUser`, `listNamespaces`), `admin/signin.ts` (`ensureSetupCode`), `server.ts` (job timers), and the plan-4 notes.

**What I ran:** one script. I bundled `src/worker.ts` with the repo's esbuild (`--platform=neutral`, Workers conditions) into the scratchpad. It bundled with no `node:` import. It also has no `Buffer`, no `__dirname`, and no `setImmediate`. The one `process.` hit is zod's `$ZodPreprocess`, not Node.

**Result:** no Critical finding. 13 Important, 15 Minor. Where a behaviour is a limit already listed in `plan-4-notes.md`, I say so and do not count it as a finding.

---

## Important

### I-1. Judged block rules stop blocking when the judge model cannot be used, even with "on failure: block"
`src/rules/run.ts:172-176` (and `:63-76`). `judgeFor` returns null when:
- the judge model is no longer active,
- its provider has no usable key (for example, the key was retired or its drain time passed),
- the key cannot be decrypted.

Each of these becomes the hit `judge_not_configured` with action `flag`. `settings.onFailure` is not read on this path, so an admin who chose "block" gets fail-open. Example: a `block` rule such as "no customer card data to the model" silently stops blocking the day the judge's key is retired.
**Fix:** treat "a judge model is set but cannot be used" as a judge failure and apply `onFailure`. Keep `judge_not_configured`, which never blocks, for `model === null` only.

### I-2. The judge is paid for before the request_id is checked
`src/pipeline.ts:125-135`. `runRules` (and its judge calls) runs before `reserveRequestId`. A call that is then refused as `request_id_reused` has already made a paid judge call. An agent in a retry loop that resends the same id pays for a judge call on every retry and gets 409 every time.
**Fix:** reserve the request_id before the rule block. Release it when the rule block rejects, the way caps already do. Or check for reuse with a read before `runRules`.

### I-3. Judge calls ignore provider and model caps
`src/rules/run.ts:63-76`. `judgeFor` does not look at `blockedByCaps`. When a provider cap or a model cap is reached, normal calls skip that provider, but every judged call still calls it. Alert email and dashboard both say "calls are blocked when the cap is reached".
**Fix:** pass the `blocked` set into `runRules` and treat a capped judge model like an unusable one (then I-1 applies).

### I-4. A device-code phishing link gives the sender the approver's session
`src/admin/cli-login.ts`, `src/admin/routes-cli.ts:32-46`, and the approve page. Anyone can `POST /admin/api/cli/login` without signing in and send the `verifyUrl` to an admin ("please approve this"). If the admin clicks Approve, the sender's CLI gets a full 12-hour session with the admin's role. The header session also skips the CSRF check, so every admin write works. This is the usual device-flow risk. The approve screen shows only the code and the expiry time.
**Fix (any of):**
- show where the request came from (IP address, user agent, how many seconds ago) next to the code;
- refuse approval for a request older than about 2 minutes;
- give CLI sessions a smaller reach (for example, no user, key, or rule writes) unless the role is needed.

### I-5. The Vercel entry replaces the setup code on every cold start
`src/vercel.ts:43` calls `ensureSetupCode`. `src/admin/signin.ts:41-48` deletes the live setup code and writes a new one every time it runs while no user exists. Vercel starts new copies freely, so the code an owner read from the log can stop working before they type it. The Worker entry avoids this with `hasLiveSetupCode` (`worker.ts:98`); Vercel does not.
**Fix:** use the same "a live code exists, leave it" check in `vercel.ts`, or move that check into `ensureSetupCode`.

### I-6. KMS calls have no timeout
`src/vault-kms.ts:56`, `:155`, `:171`. The AWS and Google requests have no `AbortSignal`. A KMS endpoint that hangs makes every gateway call wait with no end before it even reaches a provider. On Workers and Vercel it makes the request run until the platform kills it.
**Fix:** `AbortSignal.timeout(…)`, about 5 s, with the same plain error text.

### I-7. With a KMS master key, every model call and every judge call makes a KMS request
`src/pipeline.ts:149`, `src/rules/run.ts:71`, `src/catalog/sync.ts:48`. `decryptSecret` unwraps the data key through KMS each time; nothing is cached. That adds:
- KMS latency and per-request cost to every call;
- calls against the account's KMS request quota (AWS KMS throttles per account and region);
- a full outage of the gateway whenever KMS is slow or down.

**Fix:** cache the unwrapped data key in memory per `wrapped_key` value, with a short life (for example 5-15 minutes), keeping only finished values per the Workers rule in `worker.ts`.

### I-8. D1: the overview's owner query can pass 100 bound values
`src/admin/reports.ts:232-234`. `ids` holds up to `MAX_OWNERS` = 100. The second query binds those ids plus the filter's values (from, to, and any filter), so with about 97 or more agent owners the statement binds more than 100 values and D1 refuses it. The Overview then fails as a whole.
**Fix:** use `inChunks` for both queries, as `spend.ts` does.

### I-9. D1: the namespace list can pass 100 bound values
`src/admin/access.ts:134`. `shown` holds up to the page size, which is 200 at most (`MAX_PAGE_SIZE`), plus one time value. With more than 99 namespaces and a page of 100 or more, the query fails on D1.
**Fix:** `inChunks(shown)`, or cap the page at 90 on D1.

### I-10. `gw login` accepts `http://` for any host
`packages/cli/src/commands/login.ts:21-25`. The session (admin rights for an admin) is then saved and sent in clear text on every command. `verifyUrl` and the approval also travel over plain HTTP.
**Fix:** refuse `http:` unless the host is `localhost`, `127.0.0.1`, or `[::1]`. Offer an explicit `--insecure-http` flag if someone needs it.

### I-11. On Windows, the browser opener passes a server-given address through `cmd`
`packages/cli/src/bin.ts:11` and `login.ts:43`. The command is `cmd /c start "" <url>` with only `&` escaped. `verifyUrl` comes from the gateway's answer, and the only check is that it starts with `http(s)://`. A gateway answer (a hostile server, or anyone on the path when I-10 allows `http://`) holding `|`, `^`, `%VAR%` or `"` can run a command on the person's machine.
**Fix:**
- parse `verifyUrl` with `URL`;
- require its origin to equal the `--url` origin;
- open it with `rundll32 url.dll,FileProtocolHandler <url>`, or `explorer.exe <url>`, without a shell.

### I-12. The TypeScript helper makes a new request_id on every OpenAI SDK retry
`packages/sdk-ts/src/index.ts:222-227`. The `fetch` in `openaiOptions` sets a fresh `x-gw-request-id` on every HTTP attempt. The OpenAI SDK retries a timeout, 429 or 5xx twice by default. A retry after a client-side timeout, where the gateway already finished and billed the call, therefore runs the call again. The gateway's one-id-per-call rule exists to stop exactly that. The Python helper does it right: `chat()` sets one id per call, and the SDK's retries reuse it.
**Fix:** one id per logical call. For example, keep the id when `x-stainless-retry-count` is above 0, or return `maxRetries: 0` in the options. Document which one.

### I-13. The Python helper sends the token to wherever a redirect points
`packages/sdk-py/src/ai_gateway/__init__.py:104-106`. `urllib.request.urlopen` follows redirects. Its `HTTPRedirectHandler.redirect_request` copies every header except the content headers, `Authorization` included, even to another host. A gateway URL that redirects (an `http→https` hop through another host, a load balancer, a moved domain) hands the `gw_` token to the target. The TypeScript helper and the CLI use `fetch`, which drops `Authorization` on a cross-origin redirect.
**Fix:** build the opener with a redirect handler that refuses redirects (raise `GatewayError("redirect", …)`), or follows them only within the same origin.

---

## Minor

- **M-1 `src/rules/run.ts:183-187`** "On failure: block" also blocks calls whose judged rules are all `flag`. The plan says so. It is worth showing on the Rules page, because judged rules are meant to start as `flag`.
- **M-2 `src/rules/run.ts:79-91`** A judge call that timed out or failed is logged at $0. A timeout may still be billed. The gateway's own call path marks such attempts `mayHaveBilled`; the judge row does not.
- **M-3 The namespace caps miss judge spend.** Judge rows are logged under `gateway.rules` (`run.ts:82`), so a cap or alert scoped to `sales` does not count what the rules spent on `sales` calls. Token, actor, owner, provider and "all" scopes do count it. `plan-4-notes.md` item 11 ("counts toward spend caps") is true only for those scopes. Say so in `docs/rules.md`.
- **M-4 `src/rules/detect.ts:31-39`** `digits` grows with the whole digit run. A 10 MB prompt of digits builds a 10-million-entry array (tens of MB) per call. Stop collecting after 20 digits. A run that long is not a card. Keep counting it to know when it ends.
- **M-5 `src/rules/text.ts:34-48` with `run.ts:177-180`** System messages and the last message are always kept, even when they alone exceed the judge's context. The judge request then fails on every such call, and `onFailure` decides the call. Cut the last message's text to `maxChars` instead.
- **M-6 `src/rules/run.ts:72-74`** `judgeFor` does not refuse an `anthropic` judge model. The admin route refuses one, but a value stored earlier (the old demo seed did this) makes every judged call a "bad answer". Make `judgeFor` return null for the provider the chat judge cannot use. With I-1 fixed, that becomes a judge failure that follows `onFailure`.
- **M-7 `src/rules/fixed.ts:51`** A deny pattern is compiled again on every call. An admin's backtracking pattern can stall the gateway's event loop for every call in scope. That is a listed limit (notes item 4). Caching the compiled `RegExp` per rule id and settings saves work. A check that refuses nested quantifiers on save would stop the worst patterns.
- **M-8 Tool definitions and tool-call arguments are not checked by rules.** This is notes item 2. `tools` is passed through for OpenAI-shape calls (`envelope.ts:147-149`) and messages are `.loose()`, so a card number in `tool_calls[].function.arguments` or a tool description passes a `block` rule. The plan already lists it for Plan 7.
- **M-9 `src/rules/admin.ts:132-161` (`renumber`, `deleteRule`, `moveRule`)** Move and delete renumber with one UPDATE per row and no transaction, on every database. Two moves at the same moment can leave equal positions; ties fall back to id order.
- **M-10 `src/admin/cli-login.ts:22-23`** The start limit is global: 20 sign-in starts per minute for the whole gateway, with no sign-in needed. Anyone can keep `gw login` failing for everyone with one request every 3 seconds. Limit per client address as well, or raise the global number and add a per-address one.
- **M-11 `src/worker.ts:98-101`** Two Worker copies starting at once can both find no live setup code and both write one. The second deletes the first, so the first code printed fails. This is rare, at first start only.
- **M-12 `src/worker.ts:69-104`** Every request reads the config, builds the OIDC clients, a new Hono app, and runs `needsSetup` (one D1 read). Caching the built app per config would remove a D1 round trip and the rebuild from every call.
- **M-13 `src/shutdown.ts:60-64`** After the 25 s limit, the database is closed while deferred log writes may still be open. Those calls then have no log row, so spend and caps miss them. A long stream that outlives the limit is the usual case. Log a count of the writes dropped, so the gap is visible.
- **M-14 `src/vault-rotate.ts:38-43`** A network error from the old KMS key is reported as "cannot be read with the old or the new master key". Nothing is written, which is right, but the message sends the owner looking for a wrong key. Pass the KMS error text (it holds no secret) through.
- **M-15 CLI and helper small items:**
  - `config.ts:35-43`: when `session.json` already exists with a wider mode, the new session is written before `chmod`. A symlink at that path is followed. Write a temp file with mode 0600 and rename it.
  - `login.ts:68-72`: `gw logout` leaves the session valid on the gateway. `POST /admin/api/signout` with the header session already ends it (`endSession` reads the header).
  - `login.ts:49-58`: one network error during polling ends the login.
  - `sdk-ts`: a `GatewayError` from `run()` does not carry the request_id the helper made, so the caller cannot tell an admin which call failed.

## Answers to the questions asked

**1. Rules.**
- *Does a caller get the rule that should apply?*
  - Fixed rules: yes, in position order, with the first `block` stopping the check.
  - Model rules: yes; they shrink the candidate list, and `flag` model rules check only the first candidate.
  - Output-limit clamp: yes. It applies the lowest `block` limit in scope only when the caller set none. A caller who sets a higher value is blocked by the fixed rule.
  - Judged rules and the unsure band: as specified. Unsure never blocks, and a missing answer counts as unsure.
  - Judge failure: `onFailure` is followed when the judge answers badly or times out, but not when the judge cannot be used (I-1).
- *Is prompt text, a pattern, or rule text stored or returned?* No. Hits hold the id, kind, action, `p_yes`, and a fixed note. The judge note holds only `JudgeError` text (`timeout`, `HTTP n`, `bad answer`). The caller's error names the rule by its admin-given name only.
- *Are judge calls logged and counted correctly?* They are logged with the caller as actor, the token, provider and model, and they count for token, actor, owner, provider and "all" scopes. They miss namespace scopes (M-3). They are made before the request_id check (I-2), they ignore provider and model caps (I-3), and failed judge calls are logged at $0 (M-2).
- *Do the detectors run in linear time?* Yes. Each credential pattern has one bounded or single repeat, and a match succeeds as soon as its minimum length is met. The card scan is one pass, with the memory caveat in M-4. Admin deny patterns are not linear-safe (listed limit).
- *Rule block off:* yes, one `getSetting` read per call and nothing else.

**2 and 3. CLI sign-in, header session, local usage.**
- The device code is 32 random bytes, stored as a hash and handed out once (conditional claim). A disabled user's approval yields nothing.
- The header session wins over the cookie and never falls back to it, so skipping CSRF for it is safe.
- The user code has 31^8 values and lives 10 minutes.
- Risks: phishing (I-4) and a global start limit (M-10).
- Local usage validation matches the plan. Inserts stay under D1's 100 values (9 rows × 11 columns). Viewers can read every person's local usage, by design.

**4. Vault.**
- Version 2 format: the AES-GCM associated data binds the row id and provider. A KMS driver cannot read or write the old format, so a downgrade to the old format works only with the `env` key and only for rows not yet rotated.
- Rotation is all-or-nothing on SQLite and Postgres: every value is worked out and read back with the new key, then written in one transaction with each UPDATE guarded by the old values. On D1 it is resumable, not atomic (documented).
- Request shapes:
  - AWS `Encrypt` and `Decrypt` (JSON 1.1, `KeyId`, `Plaintext` and `CiphertextBlob` as base64, `EncryptionContext`) match the API.
  - Google `:encrypt` and `:decrypt` (`plaintext` and `ciphertext` as base64, `additionalAuthenticatedData`, `name` checked on encrypt) match the API.
- Errors show a status and a plain AWS type name only.
- Gaps: no timeouts (I-6), no data-key cache (I-7).

**5. Workers and D1.**
- Nothing Node-only is reachable from `worker.ts` (bundle check above).
- Places that lost their transaction:
  - `updateUser` on D1: the last-admin guard is one statement, so it holds. The session delete that follows runs apart, which is harmless because sessions read the live role and state.
  - `rotateMasterKey` on D1: a run that stops part way leaves some rows under the new key. With the gateway on either key, the calls that use the other key's providers fail until the rotation is run again.
  - `moveRule` and `deleteRule` renumbering: M-9, on every database.
- More than 100 bound values: I-8 and I-9. The other `IN` lists are chunked or small.
- Two Workers migrating at once: safe. Each migration is one `batch()` that includes the `_migrations` insert, so the second copy's batch fails on the primary key, rolls back, and finds the record.
- Setup code race: M-11.

**6. Shutdown, the jobs route, `/healthz`.**
- `/internal/jobs` is a 404 without `CRON_SECRET`. With one, it needs `Authorization: Bearer <secret>`. The two SHA-256 hashes are compared in constant time; an empty or missing value fails.
- Shutdown waits for open requests and deferred work up to 25 s, then closes the database. Log writes still open at that point are lost (M-13). Job runs are tracked in the same work set, so they are waited for.
- `/healthz` answers `{ ok: true | false }` only. It leaks nothing, though it is an unauthenticated database ping.

**7. The `gw` tool and the helpers.**
- Where the session can end up:
  - only in `session.json` (mode 0600 in a 0700 folder, M-15 caveat);
  - never in output, error text, or process arguments (`gw token` prints the token it was asked for, on stdout only);
  - in clear text over the network when the URL is `http://` (I-10).
- On 401 the tool says to run `gw login` and leaves the file in place.
- Request ids:
  - TypeScript `run()`: one new id per call.
  - TypeScript `openaiOptions`: a new id per retry (I-12).
  - Python `run()`: one new id per call.
  - Python `chat()`: one id per call, reused across retries (correct).
- Token leak on redirect in Python: I-13.

## The three riskiest findings: would a current test catch them?

1. **I-1 (judged block rules fail open when the judge cannot be used).** No. `test/rules-run.test.ts:274-279` ("a judge model that is no longer active counts as not configured") uses the default `onFailure: 'flag'`, and it asserts the flag hit. No test combines an unusable judge with `onFailure: 'block'`.
2. **I-12 (new request_id per OpenAI SDK retry).** No. `packages/sdk-ts/test/index.test.ts:174-185` asserts that two `fetch` calls get two different ids, which is the behaviour that causes the problem. A test that sends a retry (same `init`, `x-stainless-retry-count: 1`) and expects the same id would catch it.
3. **I-13 (Python helper forwards the token on a redirect).** No. `packages/sdk-py/tests/test_gateway.py` has no redirect case. A local server answering 302 to a second local server that records its headers would catch it.
