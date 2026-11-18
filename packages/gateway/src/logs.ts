import type { CallLogRow, Db } from './db/types'

export interface Attempt { model: string; provider: string; status: number; error?: string; mayHaveBilled?: true }

export type LogDraft = Omit<CallLogRow, 'latency_ms' | 'attempts' | 'attempt_count' | 'metadata'> & {
  attempts: Attempt[]
  metadata: Record<string, unknown> | null
}

export function newLogDraft(time: number): LogDraft {
  return {
    id: crypto.randomUUID(), time, status: 'rejected',
    request_id: null, namespace: null, tier: null, purpose: null,
    actor_type: null, actor_id: null, owner_id: null, token_id: null,
    provider: null, provider_key_label: null, model: null, attempts: [],
    input_tokens: 0, output_tokens: 0, cached_tokens: 0, cost_usd: 0, cost_source: null,
    error_code: null, metadata: null,
  }
}

export async function writeLog(db: Db, draft: LogDraft, now: number): Promise<void> {
  await db.insertInto('call_logs').values({
    ...draft,
    latency_ms: now - draft.time,
    attempts: JSON.stringify(draft.attempts),
    attempt_count: draft.attempts.length,
    metadata: draft.metadata ? JSON.stringify(draft.metadata) : null,
  }).execute()
}
