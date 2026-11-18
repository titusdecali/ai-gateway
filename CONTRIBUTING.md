# Contributing

Thank you for helping. This page says how to run the code and the tests, and how to send a change.

## Set up

You need Node 22 or newer and pnpm (the version in `package.json`, `packageManager`). Docker is needed only to test on Postgres and to build the image.

```
pnpm install
```

Packages: `packages/gateway` (the service), `packages/dashboard`, `packages/cli`, `packages/sdk-ts`, `packages/sdk-py`, and `deploy`.

## Development

Three commands from the repository root cover every package:

```
pnpm test        # gateway, dashboard, CLI, TypeScript helper, then the Python helper
pnpm typecheck   # each package's own type check
pnpm build       # dashboard, gateway bundle, CLI
```

CI runs the same commands on every push and pull request (`.github/workflows/ci.yml`). It runs the gateway tests on SQLite and again on Postgres 16, and the Python helper tests on Python 3.10 and 3.12. It needs no secrets.

## Run the tests

All packages:

```
pnpm test
```

One package, with its type check:

```
pnpm --filter @ai-gateway/gateway test
pnpm --filter @ai-gateway/gateway typecheck
```

The gateway tests run on **SQLite** (in memory) by default. Many of them also run on **Postgres 16** when you give them a database. Each test makes its own schema and drops it afterwards.

```
docker run -d --rm --name gw-pg-test -e POSTGRES_PASSWORD=gwtest -p 127.0.0.1:54329:5432 postgres:16-alpine -c max_connections=300
TEST_DATABASE_URL='postgres://postgres:gwtest@127.0.0.1:54329/postgres' pnpm --filter @ai-gateway/gateway test
docker stop gw-pg-test
```

Expected: the same number of tests pass as on SQLite, plus the tests that run only on Postgres. Run both before you send a change that touches the database, a migration, or a query.

Python helper:

```
cd packages/sdk-py
python3 -m unittest discover -s tests
```

Rules for tests:

- Tests never call the network and never use a real key. Use a fake `fetch`, a fake server on `127.0.0.1`, or a recorded answer saved in `test/fixtures/` (with keys and account data removed).
- Write the test first, and see it fail for the right reason, then write the code.
- A change that touches a migration adds a new one. Never edit an old migration.
- The same results must hold on SQLite and Postgres. Use Kysely's `onConflict` for upserts, and never pass an empty list to `in ()`.

## Try it locally

A local trial with no real key uses the fake provider. It needs a SQLite database. Never set these variables in production.

```
export GW_DEV_FAKE_PROVIDER=1 DATABASE_URL=sqlite:./dev.db GW_MASTER_KEY=$(openssl rand -base64 32)
pnpm --filter @ai-gateway/gateway exec tsx scripts/fake-provider.ts &
pnpm --filter @ai-gateway/gateway exec tsx scripts/dev-seed.ts
pnpm --filter @ai-gateway/gateway dev
```

`dev-seed.ts` prints two gateway tokens. Add `--demo` to fill 30 days of sample calls for the dashboard.

## Package versions

`pnpm-workspace.yaml` sets `minimumReleaseAge: 10080`. pnpm refuses a package version published less than 7 days ago. This guards against freshly published malicious releases. Do not add exclusions. If you need a new dependency, pick a version that is at least 7 days old. Keep dependencies few: the CLI and the TypeScript helper have none, and the Python helper uses the standard library only.

## Style

- Plain English in comments, messages, and docs. Short sentences. Say why, not what.
- A named constant, with a comment that says why that value, instead of a bare number.
- An environment variable only holds a secret, or a value that differs between hosts. Everything else is a setting in the database.
- An error message has a `fix` that says what to do. Messages never print a secret, a key, or a value from the environment.
- No real secret, real company, or personal detail anywhere in the repository. Examples use `gw_...`, `sk-...`, and `example.com`.

## Send a change

Start each commit message with one of these prefixes, then a short plain line:

| Prefix | Use |
|---|---|
| `ADDS:` | A new feature, file, or page. |
| `FIXES:` | A bug fix. |
| `REMOVES:` | Deleted code or a feature. |
| `UPDATES:` | A change to something that exists. |
| `REFACTOR:` | A change that does not change behaviour. |

For example: `FIXES: Alert email sent twice when two processes run the job`.

Before you open a pull request:

1. Run the tests and the type check for each package you changed.
2. Update the docs in `docs/` when behaviour changes. Run each command you write in a doc once.
3. Add a line to `CHANGELOG.md` under "Unreleased".
4. If you made a choice the docs do not cover, add it to `DECISIONS.md` with the reason and the cost.

Report a security problem in private. See [SECURITY.md](SECURITY.md).
