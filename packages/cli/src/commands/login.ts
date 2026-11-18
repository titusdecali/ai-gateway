import { parseArgs } from 'node:util'
import { deleteConfig, loadConfig, saveConfig } from '../config.ts'
import type { Env } from '../env.ts'
import { admin, call, CliError, requireSession, UsageError } from '../http.ts'

export const LOGIN_HELP = `Usage: gw login --url <gateway url> [--no-browser]

Signs in with a short code. The tool prints a code and an address, and opens the
address in your browser. Check that the code matches, then approve it there.

Options:
  --url <url>     Gateway address, for example https://gateway.example.com.
                  Optional when you are already signed in to one gateway.
  --no-browser    Do not open the browser. Open the printed address yourself.
  --help          Show this text.
`

// If the person never approves, stop after this long. The gateway also ends the request after its own limit.
const GIVE_UP_AFTER_MS = 15 * 60_000

function cleanUrl(text: string): string {
  let u: URL
  try { u = new URL(text) } catch { throw new UsageError(`"${text}" is not a web address.`, 'Use an address like https://gateway.example.com.') }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new UsageError('The gateway address must start with http:// or https://.')
  return u.origin + u.pathname.replace(/\/+$/, '')
}

export async function login(argv: string[], env: Env): Promise<void> {
  const { values } = parseArgs({ args: argv, options: { url: { type: 'string' }, 'no-browser': { type: 'boolean' } } })
  const saved = loadConfig(env.configDir)
  const rawUrl = values.url ?? saved?.url
  if (!rawUrl) throw new UsageError('No gateway address.', 'Run `gw login --url <gateway url>`.')
  const base = cleanUrl(rawUrl)

  const start = await call(env, base, '/admin/api/cli/login', { method: 'POST', body: {} })
  const { deviceCode, userCode, verifyUrl } = start
  const interval = Math.max(1, Number(start.intervalSeconds) || 2) * 1000
  if (typeof deviceCode !== 'string' || typeof userCode !== 'string' || typeof verifyUrl !== 'string') {
    throw new CliError('The gateway sign-in answer was not what this tool expects.', 'Check that the gateway and this tool are the same version.')
  }

  env.stderr(`Your code: ${userCode}\nOpen this address and approve the sign-in if the code matches:\n  ${verifyUrl}\n`)
  if (!values['no-browser'] && /^https?:\/\//.test(verifyUrl)) {
    try { await env.openBrowser(verifyUrl) } catch { env.stderr('Could not open the browser. Open the address above yourself.\n') }
  }
  env.stderr('Waiting for approval...\n')

  const deadline = env.now() + GIVE_UP_AFTER_MS
  for (;;) {
    const r = await call(env, base, '/admin/api/cli/login/poll', { method: 'POST', body: { deviceCode } })
    if (r.state === 'ok') {
      saveConfig(env.configDir, { url: base, session: r.session, expiresAt: r.expiresAt, user: r.user ?? null })
      env.stderr(`Signed in${r.user?.email ? ` as ${r.user.email}` : ''}.\n`)
      return
    }
    if (r.state === 'expired') throw new CliError('The sign-in request ended before it was approved.', 'Run `gw login` again.')
    if (env.now() + interval > deadline) throw new CliError('Waited too long for approval.', 'Run `gw login` again.')
    await env.sleep(interval)
  }
}

export const LOGOUT_HELP = `Usage: gw logout

Deletes the saved session on this machine. The session stays valid on the
gateway until it ends by itself.
`

export async function logout(_argv: string[], env: Env): Promise<void> {
  parseArgs({ args: _argv, options: {} })
  deleteConfig(env.configDir)
  env.stderr('Signed out on this machine.\n')
}

export const WHOAMI_HELP = `Usage: gw whoami

Shows the gateway, who you are signed in as, and what your grant allows.
`

export async function whoami(argv: string[], env: Env): Promise<void> {
  parseArgs({ args: argv, options: {} })
  const cfg = requireSession(env)
  const me = await admin(env, cfg, '/me')
  const u = me.user ?? {}
  const g = me.grant
  const lines = [
    `Gateway:     ${cfg.url}`,
    `User:        ${u.email ?? 'unknown'}${u.name ? ` (${u.name})` : ''}`,
    `Role:        ${u.role ?? 'unknown'}`,
    `Session ends: ${new Date(cfg.expiresAt).toISOString()}`,
    g
      ? `Grant:       namespaces ${(g.allowedNamespaces ?? []).join(', ') || 'none'}; tiers ${g.allowedTiers ? g.allowedTiers.join(', ') : 'all'}; tokens last up to ${g.maxTtlHours} hours`
      : 'Grant:       none. Ask an admin for a token grant.',
  ]
  env.stdout(lines.join('\n') + '\n')
}
