import { isD1 } from './db/d1'
import type { Db } from './db/types'
import { decryptSecret, encryptSecret, isV2, type MasterKey, type SecretContext } from './vault'

export interface RotateReport {
  /** Version 2 rows whose data key was wrapped again by the new master key. */
  rewrapped: number
  /** Old-format rows that were read with the old master key and written again in version 2 under the new one. */
  upgraded: number
  /** Rows the new master key already reads. A run that stopped half way, or ran twice, finds these. */
  alreadyDone: number
}

/**
 * Moves every provider key, and every secret saved on the Settings page, from `oldKey` to `newKey`. It works out every new value first, checks that
 * the new master key reads it back, and only then writes, in one transaction. If any row cannot be
 * read, nothing is written. Messages name a row by id and label, never by its secret.
 */
// One sealed value to move: a provider key, or a secret saved on the Settings page (email key, sign-in secret).
interface Sealed { table: 'provider_keys' | 'site_secrets'; id: string; label: string; context: SecretContext; ciphertext: string; wrapped_key: string }

export async function rotateMasterKey(db: Db, oldKey: MasterKey, newKey: MasterKey): Promise<RotateReport> {
  const keys = await db.selectFrom('provider_keys').select(['id', 'provider', 'label', 'ciphertext', 'wrapped_key']).orderBy('id').execute()
  const saved = await db.selectFrom('site_secrets').select(['id', 'ciphertext', 'wrapped_key']).orderBy('id').execute()
  const rows: Sealed[] = [
    ...keys.map((k) => ({ table: 'provider_keys' as const, id: k.id, label: k.label, context: { id: k.id, provider: k.provider }, ciphertext: k.ciphertext, wrapped_key: k.wrapped_key })),
    // The same context site.ts seals them with.
    ...saved.map((r) => ({ table: 'site_secrets' as const, id: r.id, label: `Settings page ${r.id}`, context: { id: `site:${r.id}`, provider: 'site' }, ciphertext: r.ciphertext, wrapped_key: r.wrapped_key })),
  ]
  const report: RotateReport = { rewrapped: 0, upgraded: 0, alreadyDone: 0 }
  const updates: { row: Sealed; ciphertext: string; wrapped_key: string }[] = []

  for (const row of rows) {
    const context = row.context
    // The old key's error holds no secret, and it tells a KMS outage apart from a wrong key.
    const unreadable = (cause: unknown) => new Error(`The provider key "${row.label}" (${row.id}) cannot be read with the old or the new master key. The old key's error was: ${cause instanceof Error ? cause.message : String(cause)}`, { cause })
    if (!isV2(row.ciphertext)) {
      // Old format. Read it, then write it again in version 2.
      let plaintext: string
      try { plaintext = await decryptSecret(oldKey, { ...row, ...context }) } catch (e) { throw unreadable(e) }
      const enc = await encryptSecret(newKey, plaintext, context)
      if ((await decryptSecret(newKey, { ...enc, ...context })) !== plaintext) throw new Error(`The new master key did not read back the provider key "${row.label}" (${row.id}).`)
      updates.push({ row, ciphertext: enc.ciphertext, wrapped_key: enc.wrapped_key })
      report.upgraded++
      continue
    }
    let dataKey: Uint8Array
    try {
      dataKey = await oldKey.unwrap(row.wrapped_key, context)
    } catch (e) {
      // The old key cannot read it. If the new one can, this row was done by an earlier run.
      try { await decryptSecret(newKey, { ...row, ...context }); report.alreadyDone++; continue } catch { throw unreadable(e) }
    }
    const wrapped = await newKey.wrap(dataKey, context)
    const back = await newKey.unwrap(wrapped, context)
    if (back.length !== dataKey.length || back.some((b, i) => b !== dataKey[i])) throw new Error(`The new master key did not read back the data key of "${row.label}" (${row.id}).`)
    updates.push({ row, ciphertext: row.ciphertext, wrapped_key: wrapped })
    report.rewrapped++
  }

  // D1 has no interactive transactions. Each UPDATE is guarded by the old values, and a run that stops half way
  // is finished by running it again: rows already moved are found by the new key.
  const apply = async (trx: Db) => {
    for (const u of updates) {
      // The old values are in the WHERE, so a row changed since it was read is not overwritten.
      const r = await trx.updateTable(u.row.table).set({ ciphertext: u.ciphertext, wrapped_key: u.wrapped_key })
        .where('id', '=', u.row.id).where('ciphertext', '=', u.row.ciphertext).where('wrapped_key', '=', u.row.wrapped_key).executeTakeFirst()
      if (Number(r.numUpdatedRows) !== 1) throw new Error(`The provider key "${u.row.label}" (${u.row.id}) changed while rotating. Run it again.`)
    }
  }
  if (isD1(db)) await apply(db)
  else await db.transaction().execute(apply)
  // A cached data key of the old value must not outlive the rotation.
  for (const u of updates) oldKey.forget?.(u.row.wrapped_key)
  return report
}
