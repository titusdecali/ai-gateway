import type { Db } from './db/types'

// Facts about this gateway as a whole, in the one-row `instance` table.

// The person who deploys opens the dashboard right after. A stranger who finds the address later
// needs the setup code from the server log instead.
export const OPEN_CLAIM_WINDOW_MS = 60 * 60 * 1000

/**
 * Makes the instance row on the first start, and returns it. Safe when several servers start at once:
 * the first insert wins and every server reads that same row.
 * With `makeMasterKey`, a gateway that has no master key setting gets one made here, once, and stored with the row.
 */
export async function ensureInstance(db: Db, now: number, opts: { makeMasterKey?: boolean } = {}): Promise<{ createdAt: number; masterKey: string | null }> {
  const read = () => db.selectFrom('instance').select(['created_at', 'master_key']).where('id', '=', 1).executeTakeFirst()
  let row = await read()
  if (!row) {
    await db.insertInto('instance').values({ id: 1, created_at: now, master_key: null }).onConflict((oc) => oc.column('id').doNothing()).execute()
    row = (await read())!
  }
  if (opts.makeMasterKey && row.master_key === null) {
    const key = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
    // Only a row with no key yet takes this one. If another server got there first, its key is the one read back.
    await db.updateTable('instance').set({ master_key: key }).where('id', '=', 1).where('master_key', 'is', null).execute()
    row = (await read())!
  }
  return { createdAt: row.created_at, masterKey: row.master_key }
}

/** True while the first admin may be created without the setup code from the log. */
export async function openClaimWindow(db: Db, now: number): Promise<boolean> {
  const row = await db.selectFrom('instance').select('created_at').where('id', '=', 1).executeTakeFirst()
  return row !== undefined && now - row.created_at < OPEN_CLAIM_WINDOW_MS
}
