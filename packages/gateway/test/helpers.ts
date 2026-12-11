import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { sql } from 'kysely'
import { afterEach } from 'vitest'
import { openD1 } from '../src/db/d1'
import { migrateD1 } from '../src/db/migrate-d1'
import { openPostgres, openSqlite } from '../src/db/open'
import { fakeD1 } from './fake-d1'
import { migrate } from '../src/db/migrate'
import type { CatalogModelRow, Db } from '../src/db/types'
import type { EmailMessage } from '../src/email/types'
import type { Deps } from '../src/pipeline'
import { PROVIDERS } from '../src/providers'
import { createToken } from '../src/tokens'
import { encryptSecret, envMasterKey, newMasterKeyBase64 } from '../src/vault'

export const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')

/** Set TEST_DATABASE_URL to a Postgres URL to run every test that uses makeTestDb on Postgres. Unset: SQLite in memory. */
export const TEST_PG_URL = process.env.TEST_DATABASE_URL

const openedPg: { db: Db; schema: string }[] = []

// Each Postgres test database is its own schema, so test files can run at the same time on one server.
afterEach(async () => {
  for (const { db, schema } of openedPg.splice(0)) {
    await sql.raw(`DROP SCHEMA ${schema} CASCADE`).execute(db)
    await db.destroy()
  }
})

/** Set TEST_D1=1 to run every test that uses makeTestDb on the D1 dialect, against a fake D1 with D1's limits. */
export const TEST_D1 = process.env.TEST_D1 === '1'

export async function makeTestDb(opts: { migrate?: boolean } = {}): Promise<Db> {
  const run = opts.migrate !== false
  if (TEST_D1) {
    const d1 = fakeD1()
    if (run) await migrateD1(d1)
    return openD1(d1)
  }
  if (!TEST_PG_URL) {
    const db = openSqlite(':memory:')
    if (run) await migrate(db, 'sqlite')
    return db
  }
  const schema = `gwtest_${randomUUID().replaceAll('-', '')}`
  const url = new URL(TEST_PG_URL)
  url.searchParams.set('search_path', schema)
  const db = openPostgres(url.toString())
  await sql.raw(`CREATE SCHEMA ${schema}`).execute(db)
  openedPg.push({ db, schema })
  if (run) await migrate(db, 'postgres')
  return db
}

export async function makeDeps(fetchImpl?: typeof fetch) {
  let t = 1_700_000_000_000
  const pending: Promise<unknown>[] = []
  const deps: Deps = {
    db: await makeTestDb(),
    masterKey: await envMasterKey(newMasterKeyBase64()),
    fetch: fetchImpl ?? ((async () => { throw new Error('test made a network call with no fake fetch') }) as unknown as typeof fetch),
    now: () => t,
    providers: PROVIDERS,
    defer: (p) => { pending.push(p) },
    email: null,
    publicUrl: null,
    emailFrom: null,
  }
  return { deps, advance: (ms: number) => { t += ms }, settle: () => Promise.all(pending) }
}

/** Gives deps a fake email sender. Each message sent is pushed to `sent`. While `failWith` holds an error, send throws it and nothing is pushed. */
export function withEmail(deps: Deps, publicUrl: string | null = 'https://gw.example.com') {
  const sent: EmailMessage[] = []
  const state: { failWith: Error | null } = { failWith: null }
  deps.email = { name: 'fake', send: async (m) => { if (state.failWith) throw state.failWith; sent.push(m) } }
  // As if PUBLIC_URL were set on the server.
  deps.publicUrl = publicUrl
  deps.serverUrl = publicUrl
  return { sent, failWith: (e: Error | null) => { state.failWith = e } }
}

export const model = (id: string, over: Partial<CatalogModelRow> = {}): CatalogModelRow => ({
  id, provider: 'openrouter', provider_model_id: id.replace(/^openrouter\//, ''), context_window: 200000,
  input_price: 1, output_price: 5, cached_input_price: 0.1, modalities: '["text"]', is_free: 0,
  first_seen: 0, status: 'active', quality: 70, speed: 80, quality_source: 'estimated', speed_source: 'estimated', price_source: 'provider', ...over,
})

/** One admin user, one namespace, one OpenRouter key, two models, one human token for billing.*. */
export async function seed(deps: Deps) {
  const now = deps.now()
  await deps.db.insertInto('users').values({ id: 'u1', email: 'ada@example.com', name: 'Ada', role: 'admin', created_at: now }).execute()
  await deps.db.insertInto('namespaces').values({ name: 'billing.invoice-summary', created_at: now, log_text: 0, text_retention_days: null }).execute()
  const enc = await encryptSecret(deps.masterKey, 'sk-or-test-key-1234')
  await deps.db.insertInto('provider_keys').values({ id: 'k1', provider: 'openrouter', label: 'main', ...enc, status: 'active', drain_until: null, created_at: now }).execute()
  await deps.db.insertInto('catalog_models').values([
    model('openrouter/anthropic/claude-haiku-5.5'),
    model('openrouter/anthropic/claude-opus-5.5', { input_price: 15, output_price: 75, quality: 98, speed: 40 }),
  ]).execute()
  const { id, token } = await createToken(deps.db, { label: 'laptop', actorType: 'human', actorId: 'u1', allowedNamespaces: ['billing.*'] }, now)
  return { token, tokenId: id, userId: 'u1' }
}
