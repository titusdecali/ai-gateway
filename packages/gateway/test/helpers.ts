import { openSqlite } from '../src/db/open'
import { migrate } from '../src/db/migrate'
import type { Db } from '../src/db/types'

export async function makeTestDb(): Promise<Db> {
  const db = openSqlite(':memory:')
  await migrate(db, 'sqlite')
  return db
}
