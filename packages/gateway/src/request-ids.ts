import type { Db } from './db/types'

// The brief: a request_id is unique per token for 24 hours.
export const REQUEST_ID_WINDOW_MS = 24 * 60 * 60 * 1000

/**
 * Records the id. Returns false when this token used it inside the window.
 * It counts affected rows, which Kysely fills the same way on SQLite and Postgres.
 */
export async function reserveRequestId(db: Db, tokenId: string, requestId: string, now: number): Promise<boolean> {
  const inserted = await db.insertInto('request_ids')
    .values({ token_id: tokenId, request_id: requestId, time: now })
    .onConflict((oc) => oc.columns(['token_id', 'request_id']).doNothing())
    .executeTakeFirst()
  if (Number(inserted.numInsertedOrUpdatedRows ?? 0) > 0) return true
  // The id exists. It may be reused once its last use is older than the window.
  const renewed = await db.updateTable('request_ids').set({ time: now })
    .where('token_id', '=', tokenId).where('request_id', '=', requestId)
    .where('time', '<', now - REQUEST_ID_WINDOW_MS)
    .executeTakeFirst()
  return Number(renewed.numUpdatedRows) > 0
}

/** Frees the id after a provider failure, so the caller can retry with the same id. */
export async function releaseRequestId(db: Db, tokenId: string, requestId: string): Promise<void> {
  await db.deleteFrom('request_ids').where('token_id', '=', tokenId).where('request_id', '=', requestId).execute()
}
