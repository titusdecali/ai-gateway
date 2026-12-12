import { parseArgs } from 'node:util'
import { deleteConfig, loadConfig, saveConfig } from '../config.ts'
import type { Env } from '../env.ts'
import { admin, call, CliError, NetworkError, requireSession, UsageError } from '../http.ts'

export const LOGIN_HELP = `Usage: gw login --url <gateway url> [--no-browser] [--insecure-http]

Signs in with a short code. The tool prints a code and an address, and opens the
address in your browser. Type the code from this terminal into the page, then approve it.

Options:
  --url <url>     Gateway address, for example https://gateway.example.com.
                  Optional when you are already signed in to one gateway.
  --no-browser    Do not open the browser. Open the printed address yourself.
  --insecure-http Allow an http:// address for a host that is not this machine.
                  The session then crosses the network in clear text. Avoid this.
  --help          Show this text.
`

// If the person never approves, stop after this long. The gateway also ends the request after its own limit.
const GIVE_UP_AFTER_MS = 15 * 60_000

// Clear text is safe only on this machine.
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

function cleanUrl(text: string, insecureHttp: boolean): string {
  let u: URL
  try { u = new URL(text) } catch { throw new UsageError(`"${text}" is not a web address.`, 'Use an address like https://gateway.example.com.') }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new UsageError('The gateway address must start with http:// or https://.')
  if (u.protocol === 'http:' && !LOCAL_HOSTS.has(u.hostname) && !insecureHttp) {
    throw new UsageError('The gateway address starts with http://, so your session would cross the network in clear text.', 'Use https://. For a gateway on this machine use localhost. To allow it anyway, add --insecure-http.')
  }
  // Strip "/admin" and anything after it so people who paste a dashboard URL get the gateway base.
  const path = u.pathname.replace(/\/admin(\/.*)?$/, '')
  return u.origin + path.replace(/\/+$/, '')
}

function sameOrigin(candidate: unknown, base: string): boolean {
  if (typeof candidate !== 'string') return false
  try {
    const u = new URL(candidate)
    return (u.protocol === 'https:' || u.protocol === 'http:') && u.origin === new URL(base).origin
  } catch { return false }
}

export async function login(argv: string[], env: Env): Promise<void> {
  const { values } = parseArgs({ args: argv, options: { url: { type: 'string' }, 'no-browser': { type: 'boolean' }, 'insecure-http': { type: 'boolean' } } })
  const saved = loadConfig(env.configDir)
  const rawUrl = values.url ?? saved?.url
  if (!rawUrl) throw new UsageError('No gateway address.', 'Run `gw login --url <gateway url>`.')
  const base = cleanUrl(rawUrl, values['insecure-http'] === true)

  const start = await call(env, base, '/admin/api/cli/login', { method: 'POST', body: {} })
  const { deviceCode, userCode } = start
  const interval = Math.max(1, Number(start.intervalSeconds) || 2) * 1000
  if (typeof deviceCode !== 'string' || typeof userCode !== 'string') {
    throw new CliError('The gateway sign-in answer was not what this tool expects.', 'Check that the gateway and this tool are the same version.')
  }

  // The address comes from the gateway's answer. It is used only when it is on the gateway's own origin.
  // Otherwise the tool builds the address itself. The code is not in the address: the person types it.
  const verifyUrl = sameOrigin(start.verifyUrl, base) ? String(start.verifyUrl) : `${base}/admin/cli`
  env.stderr(`Your code: ${userCode}\nOpen this address, type this code, and approve the sign-in if it matches this terminal:\n  ${verifyUrl}\n`)
  if (!values['no-browser']) {
    try { await env.openBrowser(verifyUrl) } catch { env.stderr('Could not open the browser. Open the address above yourself.\n') }
  }
  env.stderr('Waiting for approval...\n')

  const deadline = env.now() + GIVE_UP_AFTER_MS
  for (;;) {
    let r
    try {
      r = await call(env, base, '/admin/api/cli/login/poll', { method: 'POST', body: { deviceCode } })
    } catch (e) {
      if (e instanceof NetworkError) {
        env.stderr('Lost the connection to the gateway. Still waiting...\n')
        await env.sleep(interval)
        continue
      }
      throw e
    }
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

Deletes the saved session on this machine and signs out on the gateway.
`

export async function logout(_argv: string[], env: Env): Promise<void> {
  parseArgs({ args: _argv, options: {} })
  const cfg = loadConfig(env.configDir)
  if (cfg?.session) {
    try {
      await call(env, cfg.url, '/admin/api/signout', { method: 'POST', body: {}, bearer: cfg.session })
      env.stderr('Signed out on this machine and on the gateway.\n')
    } catch {
      env.stderr('Signed out on this machine. The gateway could not be reached, so the session stays valid there until it ends.\n')
    }
  } else {
    env.stderr('Signed out on this machine.\n')
  }
  deleteConfig(env.configDir)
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
