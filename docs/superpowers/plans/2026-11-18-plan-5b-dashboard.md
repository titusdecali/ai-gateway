# AI Gateway Plan 5b: Dashboard

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Every task also uses the `design-taste-frontend` skill's app-screen rules.

**Goal:** A web dashboard at `/admin` where an admin sets the gateway up and runs it, an engineer gets tokens and reads models, and a finance person reads spend. Seven pages, a sign-in screen, and a first-run setup wizard, on the admin API built in Plan 5a.

**Architecture:** `packages/dashboard`: Vue 3 + Vite + TypeScript + Vue Router, built to static files that the gateway serves. No UI kit and no chart library: the screens use the design skill's `app.css` tokens and `charts.js` SVG helpers, copied into the package. One `api.ts` wraps `fetch` for `/admin/api` (adds `x-gw-csrf: 1`, parses the error shape, redirects to sign-in on 401). Page state that should survive a link (filters, the open row) lives in the URL query.

**Spec:** brief sections 6.3 and 8 (wizard); design section 6; the "Must do in Plan 5" lists in the four notes files; `docs/superpowers/plans/2026-11-18-plan-5a-admin-api.md` for the endpoints (read the route files under `packages/gateway/src/admin/` for exact shapes).

## Design direction (decided, do not redraw)

- Skill: `design-taste-frontend`, app-screen run. Read `references/app-screens.md` in the skill folder **whole** before building. The dealt sheet is `/Users/lotus/Documents/github/ai-gateway/.taste-skill/sheet.md` (style `achromatic-ledger`, seed 902699218, light). Reprint it with the skill's `draw.mjs --app --show` when needed.
- Why this style: the product is about money and counts, read by finance and by engineers in long sessions. No colour in the chrome. The one chart hue marks the main data element. A small signal marks a figure that changed.
- **The face** (write it into the code comments of the shell): the product mark is a small gate drawn in ink from two posts and a bar, next to the name "AI Gateway" and the workspace's public host. Money figures are the only bold numbers.
- **The signature element:** the *attempt trail*. Wherever a call is shown (the Logs detail panel, the Overview's recent failures), its attempts are drawn as a short chain of model names, each with its result (a filled dot for the answer, a hollow dot with the status for a failed attempt), so a fallback reads at a glance. Only this product has it.
- **Dark theme:** the same tokens with the sheet's dark values (app-screens §9.3). Follows the system setting, with a switch in Settings that is remembered.
- Each screen's one question is named in its task below. On a 1440×900 screen every block a task names shows its header and first rows.
- Words of the trade in labels and empty states: "call", "namespace", "actor", "tier", "cap", "fallback", never "items" or "records".

## Global Constraints

- Work on branch `plan-5b-dashboard`. Implementers do not commit; the coordinator commits.
- Packages (each at least 7 days old, per `pnpm-workspace.yaml`): `vue`, `vue-router`, `vite`, `@vitejs/plugin-vue`, `typescript`, `vue-tsc`, `vitest`, `@vue/test-utils`, `happy-dom`. Nothing else: no UI kit, no chart library, no CSS framework, no icon font, no state library.
- No analytics, no external fonts or scripts at run time: the font file is bundled in the package (the gateway's content security policy allows `'self'` only).
- All event handlers are functions in `<script setup>`, never inline expressions in a template.
- **No native `<select>`.** A small `GwSelect` component (button + listbox, keyboard support) is used for every dropdown.
- Every action shows its result and the next step: a save shows what was saved, a created token shows the token once with a copy button and a working `curl`, a failed request shows the API's `message` and `fix` text next to the control that caused it.
- No secret is ever stored in `localStorage` or in the URL. A provider key and a new token live in component state only and are cleared when the panel closes.
- Forms open in a side panel (`GwPanel`), not a new page. One main action per page.
- Every list has a loading state, an empty state that says what to do next, and an error state. A zero prints as a zero and a missing value as a grey dash.
- Numbers: tabular figures, right-aligned in columns, money as `$12.34` (or more decimals under one cent), separators for thousands.
- Accessibility: every control reachable by keyboard, visible focus, labels on fields, `aria-live` for save results, contrast at least 4.5:1 for text.
- Phone width (390px): the sidebar folds into a menu button, tables keep their two most important columns and move the rest into the row's detail.
- The skill's checks must pass on every page before a task is done: `lint.mjs --app` on `packages/dashboard/src` and `inspect.mjs --app` on the built page with the gateway running, at 1440, 768, and 390, with 0 `FAIL`. Each `WARN` is fixed or defended in one sentence in the report. Then the written critique (app-screens §2.7, the seven questions), fix the worst three, look again; at most three rounds. The report lists what was run and the result.
- Tests: Vitest unit tests for `api.ts`, the URL filter state, number formatting, `GwSelect` keyboard handling, and the attempt trail. Type check with `vue-tsc --noEmit -p packages/dashboard`. No test calls the network.
- Sample data for looking at screens comes from a seed script that fills a local SQLite database through the gateway's own functions (`packages/gateway/scripts/dev-seed.ts`, extended): 30 days of calls over 6 namespaces, 5 actors (3 agents with 2 owners), 4 models on 2 providers, some failures, some fallbacks, one breached cap, three rules with hits. No placeholder names (no Acme, no John Doe, no lorem ipsum).
- Comments and UI text: plain English, short sentences.

## Tasks

### Task 1: Package, shell, sign-in, setup wizard

**Files:** `packages/dashboard/` (package.json, vite config with `base: '/admin/'`, tsconfig, `index.html`, `src/main.ts`, `src/router.ts`, `src/api.ts`, `src/styles/` with the skill's `app.css` and the sheet's tokens, `src/charts.ts` from the skill's `charts.js`, `src/components/` `GwShell`, `GwPanel`, `GwSelect`, `GwField`, `GwButton`, `GwTable`, `GwEmpty`, `GwToast`), `src/pages/SignIn.vue`, `src/pages/Setup.vue`; root `package.json` scripts `build` and `dev:dashboard`; the gateway's dev server proxies nothing: in dev, Vite proxies `/admin/api` and `/v1` to the gateway.

**Screens and their one question:**
- **Sign-in:** "How do I get in?" Email field and "Send code", then the code field. OIDC buttons for each provider `/state` lists. A `signin_error` query value is shown as a plain sentence. When email delivery is not set up, the screen says the code is printed in the server log.
- **Setup wizard** (shown when `/state` says `needsSetup`): "What do I do first?" Five steps on one screen, each one unlocking the next and showing its result: (1) the setup code from the server log, the admin's email and name; (2) the first provider key (provider picker, label, the key in a password field; after saving, only the label and last 4 show); (3) run a catalog sync and approve at least one model (shows how many models were found; a "turn on auto-approve for this provider" choice); (4) the first namespace; (5) the first token, shown once, with a working `curl` for `/v1/run` and a TypeScript and a Python snippet using the OpenAI-compatible endpoint, each with a copy button, and a "Send a test call" button that makes the call from the browser and shows the answer and the log row. The wizard can be left and resumed: each step reads the real state.

**Tests:** `api.ts` adds the header, maps the error shape, and sends a 401 to sign-in; `GwSelect` opens, moves with arrow keys, picks with Enter, closes with Escape; the wizard's step state from mocked `/state` and list answers.

### Task 2: Overview and Logs

- **Overview:** "What did we spend, and on what?" Title row: the period's spend as the largest figure, with calls, error rate, and fallback rate beside it as type, not tiles. The shared filter bar. Spend over time as stacked bars by namespace (the top 8 and "other"). Three ranked lists side by side: top namespaces, top actors, top models, each by spend with call counts and a switch to rank by calls. "Agent spend by owner" table. "Errors and fallbacks by provider" table. "Rule checks" spend as one line when above zero. "Recent failed calls" with the attempt trail, linking to Logs.
- **Logs:** "What happened on this call?" The filter bar, a search field, a "flagged" switch, the table (time, namespace, actor with owner, model, status, tokens, cost, latency), paging with "Load more", "Export CSV" for the current filter. A row opens the detail panel: every field, the attempt trail, rule hits by rule name, metadata as a key and value list, and a copy button for the request id. The open row is in the URL.
- **The shared filter bar** (`GwFilters`): date range (presets: today, 7 days, 30 days, this month; custom from and to), namespace (prefix), actor, owner, provider, model, tier, status. It reads and writes the URL query with the names Plan 5a's reports use, so a link from an alert email opens the same view, including `namespace_exact`.

**Tests:** filter state to and from the URL (including an alert email's link); money and number formatting; the attempt trail for one success, one fallback, and three failures; CSV link built from the filter.

### Task 3: Models and Access

- **Models:** "Which model answers each tier?" Tabs: Tiers (per tier: the current pick and its fallbacks for the chosen namespace, the pin and fallback editor, the thresholds editor), Catalog (table with status, provider, prices, context, quality and speed each with its source label, a "capped" mark, filters for status and provider; a row's panel edits status, scores, price, with a warning when a price of 0 and 0 is saved), Sync (last report per provider, "Sync now", auto-approve switches, the score feed switch with its attribution text). Pending models are one click from the first screen: a count next to the Catalog tab that opens the pending filter.
- **Access:** "Who can call the gateway, and with which keys?" Tabs: Tokens (table; "New token" panel with actor type, owner for agents, namespaces, tiers, models, caps, expiry; the token shown once with copy and `curl`; revoke), Provider keys (label, provider, last 4, status; add, drain with a required number of hours, retire, delete), Namespaces (name, 30-day calls and spend, text-logging setting with the note that text is not recorded yet; add, delete with the reasons when refused), People (name, email, role, state; invite, change role, disable, and the token grant editor). An engineer sees only Tokens, with their own tokens and a "New token" panel limited to their grant.

**Tests:** the token form builds the right request body for a human token, an agent token, and an engineer's own token; the role-based tab list; the key form clears the secret after saving.

### Task 4: Alerts, Rules, Settings

- **Alerts:** "What will email us, and what did?" Tabs: Rules (alert rules and caps in one table with a kind mark; the rule panel builds a sentence as it is filled in, for example "Email finance@ when any actor passes $50 in a day"; a cap says that calls are blocked when it is reached), Unusual usage (on or off, multiplier, floor, with a plain note of what they mean), History (alert events with whether the email went out and why not).
- **Rules:** "What does the rule block stop?" The master switch at the top with its state in words. The rule list in run order with drag or up and down buttons to reorder, kind, scope, action, and on or off. The rule panel has one form per kind; a judged rule starts with the action "flag" and a note to read the hits first. Judge settings (adapter, model picker limited to models the judge can use, second judge, the unsure band, timeout, what happens on failure) with a warning when judged rules exist and no judge model is set. The test box: paste a prompt, pick a namespace and a model, run, and see which rules hit, which one would block, and how long it took.
- **Settings:** "How is this gateway set up?" Read-only facts (public URL, which email sender is active and whether the From address is set, which sign-in providers are on), log retention with the 32-day floor, and the theme switch. Nothing here shows a secret.

**Tests:** the alert sentence for each scope, metric, and window; the rule form's request body per kind; reorder calls `move` with the right position.

### Task 5: Whole-dashboard check and the build wiring

Run the gateway with the seed data and the built dashboard. Walk every page as each role (admin, engineer, viewer) at 1440 and 390, in light and dark. Run the skill's `lint.mjs --app` and `inspect.mjs --app` on every page, read every screenshot, write the critique, fix the worst problems, repeat (at most three rounds). Check: the wizard on a fresh database from the setup code to a logged test call; an alert email's link opens the matching Logs view; a blocked call shows its rule in the detail panel; keyboard-only use of the token form; no native `<select>` in `src` (`grep`), no inline handlers, no network request to another origin (browser network log). Wire `pnpm build` at the repo root to build the dashboard before the gateway starts, and make the gateway's server find `packages/dashboard/dist`.

## Done when

- `pnpm --filter @ai-gateway/dashboard test` passes, `vue-tsc` is clean, and the gateway's tests still pass.
- `inspect.mjs --app` shows 0 `FAIL` on every page at 1440, 768, and 390.
- From a fresh database: the wizard runs in a browser, and its test call returns an answer and shows a log row (brief section 10).
- The report names the style and seed, the face and the signature element, each screen's question, every `WARN` left and why, and the sample data that is not real.
