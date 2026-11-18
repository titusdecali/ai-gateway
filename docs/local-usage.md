# Local agent usage

Engineers also use coding agents on their own machines (Claude Code, Codex). Those tools call providers directly and never touch the gateway. This feature lets each engineer report that usage, so the dashboard shows it next to the gateway's own numbers.

**This is reported by each machine. The gateway does not measure it.** It is stored apart, shown apart, and never counted in spend totals, caps, or alerts. A person can send wrong numbers. Treat it as a hint, not as an invoice.

## Send usage with the CLI

Sign in with `gw login`, then:

```
gw usage import --dry-run
gw usage import --since 2026-11-01
```

`--dry-run` reads the data and shows what it would send. Nothing is sent. Without options, the command reads the last 7 days for Claude Code and Codex. See [cli.md](cli.md) for installing and signing in.

The command runs [ccusage](https://ccusage.com) at one pinned version, through the first of `bunx`, `pnpm dlx`, and `npx` that works. On a machine with none of them, save the data on another machine and send the file:

```
ccusage claude daily --json --breakdown > ccusage-claude.json
gw usage import --from-file ccusage-claude.json --tool claude
```

Rows that lack a needed field are skipped, and the summary counts them. Nothing is guessed.

Sending the same day again replaces that day's row. A row is identified by person, day, tool, and model. So you can run the import every day, and it does not double count.

The first run on a real developer machine is still to be checked. See `docs/first-real-run.md`.

## Send usage with the API

The CLI calls this route. Any engineer or admin can call it, with a `gws_` session.

```
curl -X POST https://gateway.example.com/admin/api/usage/local \
  -H "Authorization: Bearer gws_..." -H "Content-Type: application/json" \
  -d '{"rows":[{"day":"2026-11-17","tool":"claude-code","model":"claude-sonnet",
        "inputTokens":1200,"outputTokens":300,"cacheReadTokens":5000,"cacheWriteTokens":100,"costUsd":0.42}]}'
```

Expected: `{"stored":1,"replaced":0}`. Send it again, and the answer is `{"stored":1,"replaced":1}`.

Rules for the rows:

- 1 to 2,000 rows per call.
- `day` is a real date as `YYYY-MM-DD` (UTC). Not in the future, and not older than 400 days.
- The four token counts are whole numbers from 0 to 2,147,483,647.
- `costUsd` is a number from 0 to 1,000,000,000.
- `tool` and `model` are 1 to 100 characters with no control characters.
- No other field is allowed. A row is always stored for the signed-in user. Nobody can write rows for another person.
- One bad row refuses the whole call and stores nothing. The error names the field.
- Two rows with the same day, tool, and model in one call keep the last one.

## Read it

Any signed-in user (viewer and up) can read it. The filters are the same as the other reports: `from` and `to` in milliseconds, and `user`.

```
curl "https://gateway.example.com/admin/api/usage/local?user=<user id>" -H "Authorization: Bearer gws_..."
```

Expected:

```json
{
  "rows": [{ "day": "2026-11-17", "user": "dev-user", "userName": "Dev", "tool": "claude-code", "model": "claude-sonnet",
             "inputTokens": 1200, "outputTokens": 300, "cacheReadTokens": 5000, "cacheWriteTokens": 100,
             "costUsd": 0.42, "source": "cli", "reportedAt": 1795017797111 }],
  "truncated": false,
  "totals": { "rows": 1, "inputTokens": 1200, "outputTokens": 300, "cacheReadTokens": 5000, "cacheWriteTokens": 100, "costUsd": 0.42 }
}
```

Rows are newest day first. The call returns at most 10,000 rows. `truncated` is true when there are more, and `totals` still cover every row in the range. The default range is the last 7 days, and the longest is 400 days.

`GET /admin/api/overview` has a `localUsage` list with the 10 highest-cost lines (person, tool, model) for its date range. Show them apart from spend, with the words "Reported by each machine. Not measured by the gateway. Not counted in spend, caps, or alerts."
