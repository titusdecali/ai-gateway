import { expect, test } from 'vitest'
import { listNamespaces } from '../src/admin/access'
import { overview, parseFilter } from '../src/admin/reports'
import { openD1 } from '../src/db/d1'
import { migrateD1 } from '../src/db/migrate-d1'
import { fakeD1 } from './fake-d1'

async function d1db() {
  const d1 = fakeD1()
  await migrateD1(d1)
  return openD1(d1)
}
const NOW = 1_700_000_000_000

test('the namespace list on D1 stays under 100 bound values with a page of 200', async () => {
  const db = await d1db()
  await db.insertInto('namespaces').values(Array.from({ length: 10 }, (_, i) => ({ name: `ns${String(i).padStart(3, '0')}`, created_at: 1, log_text: 0, text_retention_days: null }))).execute()
  for (let i = 10; i < 150; i += 9) await db.insertInto('namespaces').values(Array.from({ length: 9 }, (_, j) => ({ name: `ns${String(i + j).padStart(3, '0')}`, created_at: 1, log_text: 0, text_retention_days: null }))).execute()
  const page = await listNamespaces(db, NOW, { limit: 200 })
  expect(page.items.length).toBeGreaterThan(100)
})

test('the overview on D1 works with 100 agent owners', async () => {
  const db = await d1db()
  const base = { latency_ms: 1, status: 'ok' as const, request_id: null, namespace: 'a', tier: null, purpose: null, actor_type: 'agent' as const, provider: null, provider_key_label: null, model: null, attempts: '[]', attempt_count: 0, rule_id: null, rule_hits: null, input_tokens: 1, output_tokens: 1, cached_tokens: 0, cost_usd: 1, cost_source: null, error_code: null, metadata: null, token_id: null }
  for (let i = 0; i < 100; i++) {
    await db.insertInto('call_logs').values({ ...base, id: `l${i}`, time: NOW - 1000, actor_id: `agent${i}`, owner_id: `owner${i}` }).execute()
  }
  const body = await overview(db, parseFilter({ namespace: 'a', actor: 'agent1', from: String(NOW - 86_400_000), to: String(NOW + 1) }, NOW))
  expect(body.agentsByOwner.length).toBeLessThanOrEqual(100)
  const wide = await overview(db, parseFilter({ from: String(NOW - 86_400_000), to: String(NOW + 1) }, NOW))
  expect(wide.agentsByOwner).toHaveLength(100)
})
