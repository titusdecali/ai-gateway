// Startup settings read from the environment. Pure, so tests can call it. server.ts is a thin caller.

// Same as wrangler's local port, so one URL works in every local setup.
export const DEFAULT_PORT = 8787
// Port of the dev fake provider. Used by src/server.ts and scripts/fake-provider.ts.
export const FAKE_PROVIDER_PORT = 8799

const MIN_PORT = 1
const MAX_PORT = 65535
const DATABASE_URL_FORMS = /^(postgres:\/\/|postgresql:\/\/|sqlite:)/

export type ConfigResult =
  | { ok: true; databaseUrl: string; masterKey: string; port: number }
  | { ok: false; message: string }

/** Messages never contain the value of DATABASE_URL or GW_MASTER_KEY. */
export function readConfig(env: Record<string, string | undefined>): ConfigResult {
  const databaseUrl = env.DATABASE_URL
  if (!databaseUrl) return { ok: false, message: 'Missing environment variable DATABASE_URL. See .env.example.' }
  const masterKey = env.GW_MASTER_KEY
  if (!masterKey) return { ok: false, message: 'Missing environment variable GW_MASTER_KEY. See .env.example.' }
  if (!DATABASE_URL_FORMS.test(databaseUrl)) {
    return { ok: false, message: 'DATABASE_URL must start with postgres://, postgresql://, or sqlite:.' }
  }
  let port = DEFAULT_PORT
  if (env.PORT !== undefined) {
    port = /^\d{1,5}$/.test(env.PORT) ? Number(env.PORT) : Number.NaN
    if (!Number.isInteger(port) || port < MIN_PORT || port > MAX_PORT) {
      return { ok: false, message: `PORT must be a whole number from ${MIN_PORT} to ${MAX_PORT}.` }
    }
  }
  return { ok: true, databaseUrl, masterKey, port }
}
