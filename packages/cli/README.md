# @ai-gateway/cli

The `gw` command for the AI gateway. It has no runtime dependencies.
It needs Node 22 or newer.

## Install

```
pnpm install
pnpm --filter @ai-gateway/cli build
node packages/cli/dist/bin.js --help
```

The package has a `bin` entry named `gw`. Link it with `pnpm link` to run `gw`.

## Sign in

```
gw login --url https://gateway.example.com
```

The tool prints a short code and an address, and opens the address in your browser.
Sign in there. Check that the code matches the one in your terminal. Click Approve.
There is no local web server, so this works over SSH and in containers.

The session lasts 12 hours. It is saved in a file only you can read:
`$XDG_CONFIG_HOME/ai-gateway/session.json`, or `~/.config/ai-gateway/session.json`.
On Windows: `%APPDATA%\ai-gateway\session.json`.
The tool never prints the session.

```
gw whoami    # who you are, and what your grant allows
gw logout    # delete the saved session on this machine
```

## Get a token

```
export GW_TOKEN=$(gw token --namespace billing.* --tier fast-cheap --ttl 8h)
```

`gw token` prints the token and a newline on standard output, and nothing else.
Messages go to standard error. Use `--json` for `{ "token": "gw_...", "expiresAt": ... }`.
The limits come from your grant. An admin sets grants in the dashboard.

## Models and tiers

```
gw models
gw tiers --namespace billing.invoice-summary
```

Add `--json` for JSON. These commands make a short-lived token from your grant for the call.

## Send local agent usage

```
gw usage import --dry-run
gw usage import --since 2026-11-01
gw usage import --from-file ccusage-claude.json --tool claude
```

The tool runs [ccusage](https://ccusage.com) at one pinned version, through the first of
`bunx`, `pnpm dlx`, and `npx` that works. Without options it reads the last 7 days for Claude Code and Codex.
Use `--from-file` on a machine with none of them. Save the file with
`ccusage <claude|codex> daily --json --breakdown`.

Rows that miss a needed field are skipped and counted. Sending the same day again replaces it.
The gateway shows these numbers apart. This machine reports them. The gateway does not measure them.
They are not counted in spend, caps, or alerts.

## Exit codes

0 done. 1 failed (the message says why and what to do). 2 wrong command line.

## Tests

```
pnpm test
pnpm typecheck
```

The tests use a fake `fetch`, a fake program runner, and a fake browser opener. They make no network calls.
