import { evaluateRules } from './alerts/evaluate'
import { evaluateUnusual } from './alerts/unusual'
import { CATALOG_SYNC_INTERVAL_MS, syncCatalog } from './catalog/sync'
import type { Deps } from './pipeline'
import { REQUEST_ID_WINDOW_MS } from './request-ids'
import { getSetting, SETTING_DEFAULTS } from './settings'

// Runs on Node and on Cloudflare Workers: no timers here. Each host calls runJobs from its own scheduler.

export type JobDeps = Pick<Deps, 'db' | 'masterKey' | 'fetch' | 'now' | 'email' | 'publicUrl'> & { emailFrom: string | null }
export interface Job { name: string; everyMs: number; run(deps: JobDeps): Promise<unknown> }
export type JobResult = { ran: boolean; ok?: boolean; error?: string }

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

/** Plan 3, choice 7. Five minutes keeps a breach email within one check of the real crossing. */
export const ALERTS_INTERVAL_MS = 5 * MINUTE
/** Retention and key retirement need no finer timing than a day. */
export const DAILY_INTERVAL_MS = DAY
/**
 * How long a job holds its lock. It is longer than any job should take, so a crashed process
 * frees the job after 10 minutes. A job that runs longer may run twice at once.
 */
export const JOB_LOCK_MS = 10 * MINUTE
/**
 * Rows are never kept fewer days than this. A month cap needs the whole current month (up to 31 days),
 * and unusual usage needs 4 weeks plus an hour (28 days and a bit). 32 days covers both.
 */
export const MIN_RETENTION_DAYS = 32

export const JOBS: Job[] = [
  { name: 'catalog-sync', everyMs: CATALOG_SYNC_INTERVAL_MS, run: (d) => syncCatalog(d) },
  {
    name: 'alerts',
    everyMs: ALERTS_INTERVAL_MS,
    run: async (d) => {
      const rules = await evaluateRules(d, d.emailFrom)
      const unusual = await evaluateUnusual(d, d.emailFrom)
      return { rules, unusual }
    },
  },
  { name: 'retire-keys', everyMs: DAILY_INTERVAL_MS, run: retireKeys },
  { name: 'retention', everyMs: DAILY_INTERVAL_MS, run: purgeOldRows },
]

/** A draining key whose drain time has passed becomes retired. Routing already stops using it at that time. */
async function retireKeys(deps: JobDeps) {
  const now = deps.now()
  const r = await deps.db.updateTable('provider_keys').set({ status: 'retired' })
    .where('status', '=', 'draining').where('drain_until', 'is not', null).where('drain_until', '<=', now).executeTakeFirst()
  return { retired: Number(r.numUpdatedRows ?? 0) }
}

async function purgeOldRows(deps: JobDeps) {
  const now = deps.now()
  let days = await getSetting(deps.db, 'logs.retention_days')
  // A bad saved value must not delete everything. Use the default instead.
  if (typeof days !== 'number' || !Number.isFinite(days) || days < 1) days = SETTING_DEFAULTS['logs.retention_days']
  days = Math.max(days, MIN_RETENTION_DAYS)
  const cutoff = now - days * DAY
  const logs = await deps.db.deleteFrom('call_logs').where('time', '<', cutoff).executeTakeFirst()
  const events = await deps.db.deleteFrom('alert_events').where('time', '<', cutoff).executeTakeFirst()
  // Sign-in sessions and one-time codes that have run out.
  await deps.db.deleteFrom('sessions').where('expires_at', '<', now).execute()
  await deps.db.deleteFrom('login_codes').where('expires_at', '<', now).execute()
  await deps.db.deleteFrom('cli_logins').where('expires_at', '<', now).execute()
  const ids = await deps.db.deleteFrom('request_ids').where('time', '<', now - REQUEST_ID_WINDOW_MS).executeTakeFirst()
  return { callLogs: Number(logs.numDeletedRows), alertEvents: Number(events.numDeletedRows), requestIds: Number(ids.numDeletedRows) }
}

/**
 * One conditional write takes the lock. The row is created first when missing, then one UPDATE
 * succeeds only when no live lock exists and (unless forced) the job is due. Two processes can
 * not both see one affected row.
 */
async function takeLock(deps: JobDeps, job: Job, now: number, force: boolean): Promise<boolean> {
  await deps.db.insertInto('job_runs').values({ name: job.name, last_run: 0, locked_until: 0 }).onConflict((oc) => oc.column('name').doNothing()).execute()
  let q = deps.db.updateTable('job_runs').set({ locked_until: now + JOB_LOCK_MS }).where('name', '=', job.name).where('locked_until', '<', now)
  if (!force) q = q.where('last_run', '<=', now - job.everyMs)
  const r = await q.executeTakeFirst()
  return Number(r.numUpdatedRows ?? 0) > 0
}

/**
 * Runs every job that is due and can take its lock. `only` runs the named jobs now and ignores
 * `last_run`, but not the lock. A job that throws is recorded by error name only. The other jobs still run.
 * `jobs` is a parameter so tests can pass their own list.
 */
export async function runJobs(deps: JobDeps, only?: string[], jobs: Job[] = JOBS): Promise<Record<string, JobResult>> {
  const out: Record<string, JobResult> = {}
  for (const job of jobs) {
    if (only && !only.includes(job.name)) continue
    const now = deps.now()
    if (!(await takeLock(deps, job, now, only !== undefined))) { out[job.name] = { ran: false }; continue }
    // The value this run wrote. Release only a lock that still has it: after a very long run, another process may hold the lock.
    const lockedUntil = now + JOB_LOCK_MS
    try {
      await job.run(deps)
      out[job.name] = { ran: true, ok: true }
    } catch (e) {
      // The message may hold a key or an address. Keep the name only.
      out[job.name] = { ran: true, ok: false, error: e instanceof Error ? e.name : 'Error' }
    } finally {
      await deps.db.updateTable('job_runs').set({ last_run: now }).where('name', '=', job.name).execute()
      await deps.db.updateTable('job_runs').set({ locked_until: 0 }).where('name', '=', job.name).where('locked_until', '=', lockedUntil).execute()
    }
  }
  return out
}
