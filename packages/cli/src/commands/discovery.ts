import { parseArgs } from 'node:util'
import type { Env } from '../env.ts'
import { admin, call, CliError, requireSession } from '../http.ts'
import { table } from '../table.ts'

export const MODELS_HELP = `Usage: gw models [--json]

Lists the models your grant can use now. The tool makes a short-lived token for the call.

Options:
  --json   Print the model list as JSON.
  --help   Show this text.
`

export const TIERS_HELP = `Usage: gw tiers [--namespace <name>] [--json]

Shows each tier, the model it routes to now, and its fallbacks.

Options:
  --namespace <name>   Show the routing for one namespace.
  --json               Print the tier list as JSON.
  --help               Show this text.
`

// The token for models and tiers is used once. 15 minutes (0.25 hours) is a whole number of milliseconds.
const DISCOVERY_TTL_HOURS = 0.25

/** Makes a short-lived token from the user's own grant, returns it and its id for later revocation. */
async function discoveryToken(env: Env, namespaces?: string[]): Promise<{ token: string; id: string; base: string }> {
  const cfg = requireSession(env)
  const me = await admin(env, cfg, '/me')
  const g = me.grant
  if (!g) throw new CliError('You have no token grant.', 'Ask an admin to set which namespaces you may use.')
  const body: Record<string, unknown> = {
    label: 'gw cli discovery',
    allowedNamespaces: namespaces ?? g.allowedNamespaces,
    ...(g.allowedTiers ? { allowedTiers: g.allowedTiers } : {}),
    expiresInHours: DISCOVERY_TTL_HOURS,
  }
  const made = await admin(env, cfg, '/tokens/mine', { method: 'POST', body })
  return { token: made.token, id: made.id, base: cfg.url }
}

const price = (v: unknown) => (typeof v === 'number' ? String(v) : '-')

export async function models(argv: string[], env: Env): Promise<void> {
  const { values } = parseArgs({ args: argv, options: { json: { type: 'boolean' } } })
  const { token, id, base } = await discoveryToken(env)
  try {
    const list: any[] = (await call(env, base, '/v1/models', { bearer: token })).data ?? []
    if (values.json) { env.stdout(JSON.stringify(list, null, 2) + '\n'); return }
    env.stdout(table(
      ['ID', 'PROVIDER', 'CONTEXT', 'INPUT', 'OUTPUT', 'FREE'],
      list.map((m) => [String(m.id), String(m.provider ?? ''), String(m.context_window ?? '-'), price(m.input_price), price(m.output_price), m.is_free ? 'yes' : 'no']),
    ))
  } finally {
    await admin(env, requireSession(env), `/tokens/${id}/revoke`, { method: 'POST', body: {} }).catch(() => {}) // the key expires by itself anyway
  }
}

export async function tiers(argv: string[], env: Env): Promise<void> {
  const { values } = parseArgs({ args: argv, options: { namespace: { type: 'string' }, json: { type: 'boolean' } } })
  const { token, id, base } = await discoveryToken(env, values.namespace ? [values.namespace] : undefined)
  const q = values.namespace ? `?namespace=${encodeURIComponent(values.namespace)}` : ''
  try {
    const list: any[] = (await call(env, base, `/v1/tiers${q}`, { bearer: token })).tiers ?? []
    if (values.json) { env.stdout(JSON.stringify(list, null, 2) + '\n'); return }
    env.stdout(table(
      ['TIER', 'MODEL', 'FALLBACKS'],
      list.map((t) => [String(t.tier), t.model ?? 'none', Array.isArray(t.fallbacks) && t.fallbacks.length ? t.fallbacks.join(', ') : 'none']),
    ))
  } finally {
    await admin(env, requireSession(env), `/tokens/${id}/revoke`, { method: 'POST', body: {} }).catch(() => {}) // the key expires by itself anyway
  }
}
