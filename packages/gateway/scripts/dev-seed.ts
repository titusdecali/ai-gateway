// Dev use only. Adds a `fake` provider and a small catalog to a local SQLite database, and prints two tokens.
import { migrate } from '../src/db/migrate'
import { openSqlite } from '../src/db/open'
import { createToken } from '../src/tokens'
import { encryptSecret, envMasterKey } from '../src/vault'

const masterKeyText = process.env.GW_MASTER_KEY
if (!masterKeyText) { console.error('Missing environment variable GW_MASTER_KEY.'); process.exit(1) }

const db = openSqlite((process.env.DATABASE_URL ?? 'sqlite:./gateway.db').replace(/^sqlite:/, ''))
await migrate(db, 'sqlite')
const mk = await envMasterKey(masterKeyText)
const now = Date.now()
await db.insertInto('users').values({ id: 'dev-user', email: 'dev@example.com', name: 'Dev', role: 'admin', created_at: now }).onConflict((oc) => oc.doNothing()).execute()
await db.insertInto('namespaces').values({ name: 'dev.test', created_at: now, log_text: 0, text_retention_days: null }).onConflict((oc) => oc.doNothing()).execute()
await db.insertInto('provider_keys').values({ id: 'dev-key', provider: 'fake', label: 'fake', ...(await encryptSecret(mk, 'fake-key-0000')), status: 'active', drain_until: null, created_at: now }).onConflict((oc) => oc.doNothing()).execute()
await db.insertInto('catalog_models').values({
  id: 'fake/echo', provider: 'fake', provider_model_id: 'echo', context_window: 8000,
  input_price: 1, output_price: 2, cached_input_price: null, modalities: '["text"]', is_free: 0,
  first_seen: now, status: 'active', quality: 50, speed: 90, score_source: 'estimated',
}).onConflict((oc) => oc.doNothing()).execute()
const human = await createToken(db, { label: 'dev human', actorType: 'human', actorId: 'dev-user', allowedNamespaces: ['*'] }, now)
const agent = await createToken(db, { label: 'dev agent', actorType: 'agent', actorId: 'dev-agent', ownerId: 'dev-user', allowedNamespaces: ['*'] }, now)
console.log(`HUMAN_TOKEN=${human.token}\nAGENT_TOKEN=${agent.token}`)
await db.destroy()
