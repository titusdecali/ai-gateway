import { serve } from '@hono/node-server'
import { createApp } from './app'
import { FAKE_PROVIDER_PORT, readConfig } from './config'
import { openRouterCost } from './cost'
import { migrate } from './db/migrate'
import { openPostgres, openSqlite } from './db/open'
import type { Deps } from './pipeline'
import { PROVIDERS } from './providers'
import { openAICompatible } from './providers/openai-compatible'
import { envMasterKey, type MasterKey } from './vault'

function exitWith(message: string): never {
  console.error(message)
  process.exit(1)
}

// Check every setting before the database is opened.
const config = readConfig(process.env)
if (!config.ok) exitWith(config.message)
let masterKey: MasterKey
try {
  masterKey = await envMasterKey(config.masterKey)
} catch (e) {
  // The vault message never contains the key.
  exitWith(e instanceof Error ? e.message : 'GW_MASTER_KEY is not valid.')
}

// Dev only: `GW_DEV_FAKE_PROVIDER=1` adds a provider that points at scripts/fake-provider.ts.
const devFake = process.env.GW_DEV_FAKE_PROVIDER === '1'
if (devFake) console.warn('Dev fake provider is ON. Do not use this in production.')
const providers = devFake
  ? { ...PROVIDERS, fake: openAICompatible({ id: 'fake', baseUrl: `http://localhost:${FAKE_PROVIDER_PORT}/v1`, maxTokensField: 'max_completion_tokens', streamUsageOption: false, reportedCost: openRouterCost }) }
  : PROVIDERS

const isPostgres = !config.databaseUrl.startsWith('sqlite:')
const db = isPostgres ? openPostgres(config.databaseUrl) : openSqlite(config.databaseUrl.replace(/^sqlite:/, ''))
const applied = await migrate(db, isPostgres ? 'postgres' : 'sqlite')
if (applied > 0) console.log(`Applied ${applied} database migration(s).`)

const deps: Deps = {
  db,
  masterKey,
  fetch: globalThis.fetch,
  now: () => Date.now(),
  providers,
  email: null, // A later task wires the email sender and PUBLIC_URL.
  publicUrl: null,
  defer: (p) => { p.catch((e) => console.error('Deferred work failed:', e instanceof Error ? `${e.name}: ${e.message}` : 'unknown error')) },
}

const server = serve({ fetch: createApp(deps).fetch, port: config.port }, () => {
  console.log(`AI Gateway listening on http://localhost:${config.port}`)
})
server.on('error', (e: NodeJS.ErrnoException) => {
  exitWith(e.code === 'EADDRINUSE' ? `Port ${config.port} is already in use. Set PORT to a free port.` : `Could not start the server: ${e.code ?? e.name}.`)
})
