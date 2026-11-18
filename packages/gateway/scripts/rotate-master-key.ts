import { openPostgres, openSqlite } from '../src/db/open'
import { masterKeyFromSpec } from '../src/vault-kms'
import { rotateMasterKey } from '../src/vault-rotate'

// Moves every provider key from the old master key to a new one.
//   GW_OLD_MASTER_KEY=<old value> GW_MASTER_KEY=<new value> DATABASE_URL=... pnpm --filter @ai-gateway/gateway rotate-master-key
// Both values take the same forms as GW_MASTER_KEY: base64, aws-kms:<key ARN>, or gcp-kms:<key resource name>.
// Stop the gateway first, or accept that calls made during the run use the old values until it ends.
// After it prints "Done", start the gateway with the new GW_MASTER_KEY and remove GW_OLD_MASTER_KEY.
// Run it again if it stopped half way. Rows it already moved are skipped.
function exitWith(message: string): never {
  console.error(message)
  process.exit(1)
}

const databaseUrl = process.env.DATABASE_URL
const oldSpec = process.env.GW_OLD_MASTER_KEY
const newSpec = process.env.GW_MASTER_KEY
if (!databaseUrl) exitWith('Missing environment variable DATABASE_URL.')
if (!oldSpec) exitWith('Missing environment variable GW_OLD_MASTER_KEY. Set it to the master key the gateway uses now.')
if (!newSpec) exitWith('Missing environment variable GW_MASTER_KEY. Set it to the new master key.')

const sources = { env: process.env, fetch: globalThis.fetch }
const isPostgres = !databaseUrl.startsWith('sqlite:')
if (isPostgres && !/^postgres(ql)?:\/\//.test(databaseUrl)) exitWith('DATABASE_URL must start with postgres://, postgresql://, or sqlite:.')
const db = isPostgres ? openPostgres(databaseUrl) : openSqlite(databaseUrl.replace(/^sqlite:/, ''))
try {
  // Messages from the vault never hold a key value.
  const report = await rotateMasterKey(db, await masterKeyFromSpec(oldSpec, sources), await masterKeyFromSpec(newSpec, sources))
  console.log(`Done. Re-wrapped ${report.rewrapped}, moved to version 2 ${report.upgraded}, already on the new key ${report.alreadyDone}.`)
} catch (e) {
  console.error(e instanceof Error ? e.message : 'Rotation failed.')
  process.exitCode = 1
} finally {
  await db.destroy()
}
