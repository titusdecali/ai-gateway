import { loadConfig, type Config } from './config.ts'
import type { Env } from './env.ts'

/** An error the person can act on. `fix` says what to do. */
export class CliError extends Error {
  constructor(message: string, readonly fix = '', readonly exitCode = 1) {
    super(message)
    this.name = 'CliError'
  }
}

/** The gateway could not be reached at all: no answer, so trying again may work. */
export class NetworkError extends CliError {}

/** A wrong command line. Exit code 2. */
export class UsageError extends CliError {
  constructor(message: string, fix = '') { super(message, fix, 2) }
}

const NOT_SIGNED_IN = 'Run `gw login --url <gateway url>`.'

/** The saved session, or an error that says to sign in. */
export function requireSession(env: Env): Config {
  const cfg = loadConfig(env.configDir)
  if (!cfg) throw new CliError('You are not signed in.', NOT_SIGNED_IN)
  if (cfg.expiresAt <= env.now()) throw new CliError('Your session has ended.', `Run \`gw login\` to sign in again.`)
  return cfg
}

/** Reads the gateway error shape `{ error: { code, message, fix } }`. Any other body is not shown. */
export async function errorFrom(res: Response): Promise<CliError> {
  let body: any = null
  try { body = await res.json() } catch { /* not JSON */ }
  const e = body?.error
  if (e && typeof e.message === 'string') {
    const fix = typeof e.fix === 'string' ? e.fix : ''
    if (res.status === 401 && e.code === 'not_signed_in') return new CliError(e.message, 'Run `gw login` to sign in again.')
    return new CliError(e.message, fix)
  }
  return new CliError(`The gateway answered with HTTP ${res.status}.`, 'Check the gateway address and that the gateway is running.')
}

export interface CallOptions {
  method?: 'GET' | 'POST'
  body?: unknown
  /** `Bearer` value. Left out for the login calls, which have no session yet. */
  bearer?: string
}

/** Calls the gateway and returns the parsed JSON. A non-2xx answer becomes a CliError. */
export async function call(env: Env, base: string, path: string, o: CallOptions = {}): Promise<any> {
  const headers: Record<string, string> = {}
  if (o.bearer) headers.authorization = `Bearer ${o.bearer}`
  if (o.body !== undefined) headers['content-type'] = 'application/json'
  // The admin API needs this header on every request. It is harmless on /v1.
  headers['x-gw-csrf'] = '1'
  let res: Response
  try {
    res = await env.fetch(base + path, { method: o.method ?? 'GET', headers, ...(o.body === undefined ? {} : { body: JSON.stringify(o.body) }) })
  } catch (e) {
    // The error text of a failed request can hold the address only. It never holds a header value.
    throw new NetworkError(`Could not reach ${base}.`, e instanceof Error && e.message ? `The network said: ${e.message}` : 'Check the address and your network.')
  }
  if (!res.ok) throw await errorFrom(res)
  try { return await res.json() } catch { throw new CliError('The gateway answer was not JSON.', 'Check the gateway address.') }
}

/** A call to the admin API with the saved session. */
export function admin(env: Env, cfg: Config, path: string, o: Omit<CallOptions, 'bearer'> = {}): Promise<any> {
  return call(env, cfg.url, `/admin/api${path}`, { ...o, bearer: cfg.session })
}
