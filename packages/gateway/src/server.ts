import { serve } from '@hono/node-server'
import { createApp } from './app'
import { migrate } from './db/migrate'
import { openPostgres, openSqlite } from './db/open'
import type { Deps } from './pipeline'
import { PROVIDERS } from './providers'
import { openAICompatible } from './providers/openai-compatible'
import { envMasterKey } from './vault'

// Default port. Same as wrangler's local port, so one URL works in every local setup.
const DEFAULT_PORT = 8787

function need(name: string): string {
  const v = process.env[name]
  if (!v) { console.error(`Missing environment variable ${name}. See .env.example.`); process.exit(1) }
  return v
}

// Dev only: `GW_DEV_FAKE_PROVIDER=1` adds a provider that points at scripts/fake-provider.ts.
const devFake = process.env.GW_DEV_FAKE_PROVIDER === '1'
if (devFake) console.warn('Dev fake provider is ON. Do not use this in production.')
const providers = devFake
  ? { ...PROVIDERS, fake: openAICompatible({ id: 'fake', baseUrl: 'http://localhost:8799/v1' }) }
  : PROVIDERS

const url = need('DATABASE_URL')
const isPostgres = /^postgres(ql)?:\/\//.test(url)
const db = isPostgres ? openPostgres(url) : openSqlite(url.replace(/^sqlite:/, ''))
const applied = await migrate(db, isPostgres ? 'postgres' : 'sqlite')
if (applied > 0) console.log(`Applied ${applied} database migration(s).`)

const deps: Deps = {
  db,
  masterKey: await envMasterKey(need('GW_MASTER_KEY')),
  fetch: globalThis.fetch,
  now: () => Date.now(),
  providers,
  defer: (p) => { p.catch((e) => console.error('Deferred work failed:', e)) },
}

const port = Number(process.env.PORT ?? DEFAULT_PORT)
serve({ fetch: createApp(deps).fetch, port })
console.log(`AI Gateway listening on http://localhost:${port}`)
