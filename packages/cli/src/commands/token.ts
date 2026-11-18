import { parseArgs } from 'node:util'
import { TIERS } from '../tiers.ts'
import type { Env } from '../env.ts'
import { admin, requireSession, UsageError } from '../http.ts'

export const TOKEN_HELP = `Usage: gw token --namespace <pattern>... [--tier <tier>...] [--ttl 8h] [--label <text>] [--json]

Makes a gateway token and prints it, with nothing else, on standard output.
Messages go to standard error, so this works:
  export GW_TOKEN=$(gw token --namespace billing.*)

The token's limits come from your grant. If you ask for more, the gateway says so.

Options:
  --namespace <pattern>   A namespace the token may use, like billing.* or billing.invoice-summary.
                          Repeat it for more. Required.
  --tier <tier>           A tier the token may use. Repeat it for more. One of: ${TIERS.join(', ')}.
  --ttl <time>            How long the token lasts: 30m, 8h, or 2d. Default: your grant's longest.
  --label <text>          A name for the token. Default: "gw cli".
  --json                  Print {"token": "...", "expiresAt": ...} instead.
  --help                  Show this text.
`

/** "30m", "8h", "2d" to hours. Whole numbers only, above zero. */
export function parseTtl(text: string): number {
  const m = /^(\d+)([mhd])$/.exec(text)
  const n = m ? Number(m[1]) : 0
  if (!m || n <= 0) throw new UsageError(`"${text}" is not a valid ttl.`, 'Use a whole number and a unit: 30m, 8h, or 2d.')
  return n * { m: 1 / 60, h: 1, d: 24 }[m[2] as 'm' | 'h' | 'd']
}

export async function token(argv: string[], env: Env): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: {
      namespace: { type: 'string', multiple: true }, tier: { type: 'string', multiple: true },
      ttl: { type: 'string' }, label: { type: 'string' }, json: { type: 'boolean' },
    },
  })
  const namespaces = values.namespace ?? []
  if (namespaces.length === 0) throw new UsageError('Give at least one --namespace.', 'Example: gw token --namespace billing.*')
  const tiers = values.tier
  for (const t of tiers ?? []) {
    if (!(TIERS as readonly string[]).includes(t)) throw new UsageError(`"${t}" is not a tier.`, `Use one of: ${TIERS.join(', ')}.`)
  }
  const body: Record<string, unknown> = { label: values.label ?? 'gw cli', allowedNamespaces: namespaces }
  if (tiers) body.allowedTiers = tiers
  if (values.ttl !== undefined) body.expiresInHours = parseTtl(values.ttl)

  const made = await admin(env, requireSession(env), '/tokens/mine', { method: 'POST', body })
  if (values.json) env.stdout(JSON.stringify({ token: made.token, expiresAt: made.expires_at ?? null }) + '\n')
  else env.stdout(`${made.token}\n`)
}
