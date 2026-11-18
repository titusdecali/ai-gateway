import type { UserRow } from '../db/types'
import { fail } from '../errors'
import type { Deps } from '../pipeline'
import { hashToken } from '../tokens'
import { createSession, HEADER_SESSION_PREFIX, normalizeCode, randomCode, randomValue } from './session'

// Command-line sign-in. The CLI starts a request and holds a long device code. The person compares a
// short user code in the browser and approves. The CLI then polls once and gets its own session.
// Every code is stored as a hash or looked up from rows, so the limits hold with more than one server.

// Long enough to open the browser, sign in, and compare the code.
export const CLI_LOGIN_TTL_MS = 10 * 60 * 1000
// Far more starts than a business needs in a minute. Stops anyone from filling the table.
export const MAX_CLI_LOGINS_PER_MINUTE = 20
// Slow enough to be cheap for the gateway, fast enough that the person sees the result at once.
export const CLI_POLL_INTERVAL_SECONDS = 3

// 31^8 codes make a guess hopeless, but the page is open to every signed-in user. Ten wrong tries is plenty for typing mistakes.
export const MAX_WRONG_USER_CODES = 10
const WRONG_CODE_WINDOW_MS = 10 * 60 * 1000
const wrongKey = (userId: string) => `cli:${userId}`

/** Throws rate_limited when this user has typed too many wrong user codes lately. */
async function checkLookupLimit(deps: LoginDeps, userId: string): Promise<void> {
  const wrong = await deps.db.selectFrom('login_codes').select((eb) => eb.fn.countAll().as('n'))
    .where('email', '=', wrongKey(userId)).where('purpose', '=', 'wrong_try').where('created_at', '>', deps.now() - WRONG_CODE_WINDOW_MS).executeTakeFirst()
  if (Number(wrong?.n ?? 0) >= MAX_WRONG_USER_CODES) throw fail('rate_limited', 'Too many wrong sign-in codes were typed.', 'Wait 10 minutes, then type the code shown in your terminal.')
}

async function noteWrongCode(deps: LoginDeps, userId: string): Promise<void> {
  const now = deps.now()
  await deps.db.insertInto('login_codes').values({ code_hash: await hashToken(`wrong:${crypto.randomUUID()}`), email: wrongKey(userId), purpose: 'wrong_try', data: null, created_at: now, expires_at: now + WRONG_CODE_WINDOW_MS, used_at: null }).execute()
}

type LoginDeps = Pick<Deps, 'db' | 'now'>

const deviceHash = (deviceCode: string) => hashToken(`cli:${deviceCode}`)

/** A new request. Null when too many were started in the last minute. */
export async function startCliLogin(deps: LoginDeps): Promise<{ deviceCode: string; userCode: string } | null> {
  const now = deps.now()
  const recent = await deps.db.selectFrom('cli_logins').select((eb) => eb.fn.countAll().as('n')).where('created_at', '>', now - 60_000).executeTakeFirst()
  if (Number(recent?.n ?? 0) >= MAX_CLI_LOGINS_PER_MINUTE) return null
  const deviceCode = randomValue()
  const userCode = randomCode()
  await deps.db.insertInto('cli_logins').values({
    code_hash: await deviceHash(deviceCode), user_code: userCode, user_id: null, session_hash: null,
    created_at: now, expires_at: now + CLI_LOGIN_TTL_MS, approved_at: null, claimed_at: null,
  }).execute()
  return { deviceCode, userCode }
}

export type CliLoginState = 'pending' | 'approved'

/** The live request with this user code, or null. A claimed or expired request is not live. */
export async function findCliLogin(deps: LoginDeps, typedUserCode: string, userId: string): Promise<{ userCode: string; createdAt: number; ageSeconds: number; state: CliLoginState } | null> {
  const now = deps.now()
  await checkLookupLimit(deps, userId)
  const userCode = normalizeCode(typedUserCode)
  const r = await deps.db.selectFrom('cli_logins').select(['created_at', 'approved_at'])
    .where('user_code', '=', userCode).where('expires_at', '>', now).where('claimed_at', 'is', null)
    .orderBy('created_at', 'desc').executeTakeFirst()
  if (!r) { await noteWrongCode(deps, userId); return null }
  return { userCode, createdAt: r.created_at, ageSeconds: Math.max(0, Math.floor((now - r.created_at) / 1000)), state: r.approved_at === null ? 'pending' : 'approved' }
}

/** Binds a pending request to the user. One conditional write, so two approvals cannot both win. */
export async function approveCliLogin(deps: LoginDeps, typedUserCode: string, userId: string): Promise<boolean> {
  const now = deps.now()
  await checkLookupLimit(deps, userId)
  const r = await deps.db.updateTable('cli_logins').set({ user_id: userId, approved_at: now })
    .where('user_code', '=', normalizeCode(typedUserCode)).where('expires_at', '>', now)
    .where('approved_at', 'is', null).where('claimed_at', 'is', null).executeTakeFirst()
  if (Number(r.numUpdatedRows) > 0) return true
  await noteWrongCode(deps, userId)
  return false
}

export type CliPoll =
  | { state: 'pending' | 'expired' }
  | { state: 'ok'; session: string; expiresAt: number; user: UserRow }

/**
 * What the CLI gets for its device code. The session is given out once: the claim is one
 * conditional write. An unknown, expired, or already claimed code all read as 'expired'.
 */
export async function pollCliLogin(deps: LoginDeps, deviceCode: string): Promise<CliPoll> {
  const now = deps.now()
  const hash = await deviceHash(deviceCode)
  const row = await deps.db.selectFrom('cli_logins').select(['approved_at', 'claimed_at', 'expires_at']).where('code_hash', '=', hash).executeTakeFirst()
  if (!row || row.claimed_at !== null || row.expires_at <= now) return { state: 'expired' }
  if (row.approved_at === null) return { state: 'pending' }
  const claim = await deps.db.updateTable('cli_logins').set({ claimed_at: now })
    .where('code_hash', '=', hash).where('claimed_at', 'is', null).where('approved_at', 'is not', null).where('expires_at', '>', now).executeTakeFirst()
  if (Number(claim.numUpdatedRows) === 0) return { state: 'expired' }
  const bound = await deps.db.selectFrom('cli_logins').select('user_id').where('code_hash', '=', hash).executeTakeFirst()
  const user = bound?.user_id ? await deps.db.selectFrom('users').selectAll().where('id', '=', bound.user_id).executeTakeFirst() : undefined
  // A user who was turned off after approving gets nothing. The request stays claimed.
  if (!user || user.disabled_at !== null) return { state: 'expired' }
  const session = await createSession(deps, user.id, HEADER_SESSION_PREFIX)
  await deps.db.updateTable('cli_logins').set({ session_hash: session.hash }).where('code_hash', '=', hash).execute()
  return { state: 'ok', session: session.value, expiresAt: session.expiresAt, user }
}
