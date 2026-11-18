import { syncCatalog } from '../src/catalog/sync'
import { readConfig } from '../src/config'
import { migrate } from '../src/db/migrate'
import { openPostgres, openSqlite } from '../src/db/open'
import type { MasterKey } from '../src/vault'
import { masterKeyFromSpec } from '../src/vault-kms'

// Runs one catalog sync and prints the report. Plan 3 schedules the same function every 6 hours.
const config = readConfig(process.env)
if (!config.ok) { console.error(config.message); process.exit(1) }
let masterKey: MasterKey
try {
  masterKey = await masterKeyFromSpec(config.masterKey, { env: process.env, fetch: globalThis.fetch })
} catch (e) {
  // The vault message never contains the key.
  console.error(e instanceof Error ? e.message : 'GW_MASTER_KEY is not valid.')
  process.exit(1)
}
const isPostgres = !config.databaseUrl.startsWith('sqlite:')
const db = isPostgres ? openPostgres(config.databaseUrl) : openSqlite(config.databaseUrl.replace(/^sqlite:/, ''))
await migrate(db, isPostgres ? 'postgres' : 'sqlite')
try {
  const report = await syncCatalog({ db, masterKey, fetch: globalThis.fetch, now: () => Date.now() })
  for (const [provider, r] of Object.entries(report.providers)) {
    console.log(r.ok ? `${provider}: ${r.added} added, ${r.updated} updated, ${r.retired} retired` : `${provider}: failed (${r.error})`)
    if (!r.ok) process.exitCode = 1
  }
  if (report.scoreFeed) {
    console.log(report.scoreFeed.ok ? `score feed: ${report.scoreFeed.matched} models matched` : `score feed: failed (${report.scoreFeed.error})`)
    if (!report.scoreFeed.ok) process.exitCode = 1
  }
  if (Object.keys(report.providers).length === 0) console.log('No provider has a usable key. Nothing was synced.')
} finally {
  await db.destroy()
}
