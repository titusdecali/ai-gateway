// Dev use only. Adds a `fake` provider and a small catalog to a local SQLite database, and prints two tokens.
import { migrate } from '../src/db/migrate'
import { openSqlite } from '../src/db/open'
import { createToken } from '../src/tokens'
import { encryptSecret, envMasterKey } from '../src/vault'

// Guard: this script writes a fake provider key and tokens. Run it only on a local SQLite dev database.
if (process.env.GW_DEV_FAKE_PROVIDER !== '1' || !process.env.DATABASE_URL?.startsWith('sqlite:')) {
  console.error('dev-seed only runs with GW_DEV_FAKE_PROVIDER=1 and a DATABASE_URL that starts with sqlite:.')
  process.exit(1)
}

const masterKeyText = process.env.GW_MASTER_KEY
if (!masterKeyText) { console.error('Missing environment variable GW_MASTER_KEY.'); process.exit(1) }

const db = openSqlite(process.env.DATABASE_URL.replace(/^sqlite:/, ''))
await migrate(db, 'sqlite')
const mk = await envMasterKey(masterKeyText)
const now = Date.now()
await db.insertInto('users').values({ id: 'dev-user', email: 'dev@example.com', name: 'Dev', role: 'admin', created_at: now }).onConflict((oc) => oc.doNothing()).execute()
await db.insertInto('namespaces').values({ name: 'dev.test', created_at: now, log_text: 0, text_retention_days: null }).onConflict((oc) => oc.doNothing()).execute()
await db.insertInto('provider_keys').values({ id: 'dev-key', provider: 'fake', label: 'fake', ...(await encryptSecret(mk, 'fake-key-0000')), status: 'active', drain_until: null, created_at: now }).onConflict((oc) => oc.doNothing()).execute()
const fakeModel = {
  provider: 'fake', context_window: 8000, cached_input_price: null, modalities: '["text"]', is_free: 0,
  first_seen: now, status: 'active', quality: 50, speed: 90, quality_source: 'estimated', speed_source: 'estimated', price_source: 'provider',
} as const
await db.insertInto('catalog_models').values([
  { ...fakeModel, id: 'fake/echo', provider_model_id: 'echo', input_price: 1, output_price: 2 },
  // The fake provider answers HTTP 500 for this model. It is the cheapest, so tier `cheapest` tries it first and then falls back.
  { ...fakeModel, id: 'fake/fail-always', provider_model_id: 'fail-always', input_price: 0.1, output_price: 0.1 },
]).onConflict((oc) => oc.doNothing()).execute()
const human = await createToken(db, { label: 'dev human', actorType: 'human', actorId: 'dev-user', allowedNamespaces: ['*'] }, now)
const agent = await createToken(db, { label: 'dev agent', actorType: 'agent', actorId: 'dev-agent', ownerId: 'dev-user', allowedNamespaces: ['*'] }, now)
console.log(`HUMAN_TOKEN=${human.token}\nAGENT_TOKEN=${agent.token}`)
await db.destroy()
