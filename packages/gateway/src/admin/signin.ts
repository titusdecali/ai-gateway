import { escapeHtml } from '../alerts/message'
import type { Db } from '../db/types'
import type { Deps } from '../pipeline'
import { hashToken } from '../tokens'
import { verifyPassword } from './password'
import { normalizeCode, normalizeEmail, randomCode, randomValue } from './session'

// One-time codes: the setup code for the first admin, and sign-in codes sent by email.
// Every code is stored as a hash. Limits are counted from rows, so they hold with more than one server.

// Long enough to find the email and type the code. Short enough that an old email is useless.
export const SIGNIN_CODE_TTL_MS = 10 * 60 * 1000
// The installer may read the log some time after the first start.
export const SETUP_CODE_TTL_MS = 24 * 60 * 60 * 1000
// More than a person needs. Stops one address from being flooded with code emails.
export const MAX_CODES_PER_HOUR = 5
// 8 characters from 31 gives about 8.5e11 codes. Five tries make a guess hopeless.
export const MAX_WRONG_TRIES = 5
const HOUR_MS = 60 * 60 * 1000
// Far more sign-in starts than a business needs in a minute.
export const MAX_OIDC_STARTS_PER_MINUTE = 20
// The setup code makes the first admin, so guessing must be hopeless. Ten tries is plenty for typing mistakes.
export const MAX_WRONG_SETUP_TRIES = 10
/** Wrong setup tries are stored under this value in the email column. No real address looks like it. */
const SETUP_TRIES_KEY = 'setup'

type CodeDeps = Pick<Deps, 'db' | 'now'>

const signinHash = (email: string, code: string) => hashToken(`signin:${email}:${code}`)
const setupHash = (code: string) => hashToken(`setup:${code}`)

/** True while no user exists. The gateway then offers the setup flow and nothing else. */
export async function needsSetup(db: Db): Promise<boolean> {
  const row = await db.selectFrom('users').select((eb) => eb.fn.countAll().as('n')).executeTakeFirst()
  return Number(row?.n ?? 0) === 0
}

/**
 * Makes a fresh setup code while no user exists, and returns it so the server can print it once.
 * Older setup codes stop working. Returns null when setup is already done.
 */
export async function ensureSetupCode(deps: CodeDeps): Promise<string | null> {
  if (!(await needsSetup(deps.db))) return null
  const code = randomCode()
  const now = deps.now()
  await deps.db.deleteFrom('login_codes').where('purpose', '=', 'setup').execute()
  await deps.db.deleteFrom('login_codes').where('purpose', '=', 'wrong_try').where('email', '=', SETUP_TRIES_KEY).execute()
  await deps.db.insertInto('login_codes').values({ code_hash: await setupHash(code), email: '', purpose: 'setup', data: null, created_at: now, expires_at: now + SETUP_CODE_TTL_MS, used_at: null }).execute()
  return `${code.slice(0, 4)}-${code.slice(4)}`
}

/**
 * Like ensureSetupCode, but leaves a live code alone and returns null. For entries that start often
 * (Vercel, Workers): a new start must not replace the code the owner just read from the log.
 */
export async function ensureSetupCodeIfNoneLive(deps: CodeDeps): Promise<string | null> {
  const live = await deps.db.selectFrom('login_codes').select('code_hash').where('purpose', '=', 'setup').where('used_at', 'is', null).where('expires_at', '>', deps.now()).executeTakeFirst()
  if (live !== undefined) return null
  return ensureSetupCode(deps)
}

/** True when the code is the live setup code. It is marked used, so it works once. */
export async function useSetupCode(deps: CodeDeps, typed: string): Promise<boolean> {
  const now = deps.now()
  // After too many wrong tries the code is dead. A restart of the server makes a new one.
  const wrong = await deps.db.selectFrom('login_codes').select((eb) => eb.fn.countAll().as('n'))
    .where('email', '=', SETUP_TRIES_KEY).where('purpose', '=', 'wrong_try').executeTakeFirst()
  if (Number(wrong?.n ?? 0) >= MAX_WRONG_SETUP_TRIES) return false
  const r = await deps.db.updateTable('login_codes').set({ used_at: now })
    .where('code_hash', '=', await setupHash(normalizeCode(typed))).where('purpose', '=', 'setup')
    .where('used_at', 'is', null).where('expires_at', '>', now).executeTakeFirst()
  if (Number(r.numUpdatedRows) > 0) return true
  await deps.db.insertInto('login_codes').values({ code_hash: await hashToken(`wrong:${crypto.randomUUID()}`), email: SETUP_TRIES_KEY, purpose: 'wrong_try', data: null, created_at: now, expires_at: now + SETUP_CODE_TTL_MS, used_at: null }).execute()
  return false
}

/**
 * Sends a sign-in code to a known, enabled user. It never tells the caller whether the email is
 * known. With no email sender set up, the code is printed to the server log, so the first admin
 * can still get in.
 */
export async function sendSigninCode(deps: Pick<Deps, 'db' | 'now' | 'email' | 'emailFrom' | 'defer'>, typedEmail: string): Promise<void> {
  const email = normalizeEmail(typedEmail)
  const now = deps.now()
  // Only the server log says why no code came. The caller gets the same answer either way.
  const user = await deps.db.selectFrom('users').select(['id', 'email', 'disabled_at']).where('email', '=', email).executeTakeFirst()
  if (!user || user.disabled_at !== null) {
    console.log(`AI Gateway sign-in code: none for ${email}, because no active account has that email.`)
    return
  }
  const recent = await deps.db.selectFrom('login_codes').select((eb) => eb.fn.countAll().as('n'))
    .where('email', '=', email).where('purpose', '=', 'signin').where('created_at', '>', now - HOUR_MS).executeTakeFirst()
  if (Number(recent?.n ?? 0) >= MAX_CODES_PER_HOUR) {
    console.log(`AI Gateway sign-in code: none for ${email}, because ${MAX_CODES_PER_HOUR} codes were already sent in the last hour.`)
    return
  }

  const code = randomCode()
  await deps.db.insertInto('login_codes').values({ code_hash: await signinHash(email, code), email, purpose: 'signin', data: null, created_at: now, expires_at: now + SIGNIN_CODE_TTL_MS, used_at: null }).execute()
  const shown = `${code.slice(0, 4)}-${code.slice(4)}`
  // Read once: on Node the shared deps can change (an admin removes the email service) while the send runs.
  const sender = deps.email
  if (!sender || !deps.emailFrom) {
    console.log(`AI Gateway sign-in code for ${email}: ${shown} (email is not set up, so the code is printed here)`)
    return
  }
  const minutes = SIGNIN_CODE_TTL_MS / 60_000
  // The send runs in the background. A known and an unknown email then take the same time to answer.
  deps.defer(sender.send({
      from: deps.emailFrom, to: [email], subject: `[AI Gateway] Your sign-in code: ${shown}`,
      text: `Your AI Gateway sign-in code is ${shown}\n\nIt works once and for ${minutes} minutes. If you did not ask for it, ignore this email.`,
      html: `<p>Your AI Gateway sign-in code is <strong>${escapeHtml(shown)}</strong></p><p>It works once and for ${minutes} minutes. If you did not ask for it, ignore this email.</p>`,
  }).then(() => {
    console.log(`AI Gateway sign-in code: emailed to ${email} through ${sender.name}.`)
  }, (e: unknown) => {
    // The caller got its answer already. The code goes to the log, as when email is not set up, so the operator
    // can pass it on: a person with no password has no other way in. An EmailError message is a status or an error code.
    console.error(`AI Gateway sign-in code for ${email}: ${shown} (the email failed: ${e instanceof Error ? e.message : 'unknown error'})`)
  }))
}

/**
 * Checks a sign-in code. Returns the user id, or null. A code works once. After too many wrong
 * tries for one email, every code for that email stops working until the tries are 10 minutes old.
 */
export async function useSigninCode(deps: CodeDeps, typedEmail: string, typedCode: string): Promise<string | null> {
  const email = normalizeEmail(typedEmail)
  const now = deps.now()
  const wrong = await deps.db.selectFrom('login_codes').select((eb) => eb.fn.countAll().as('n'))
    .where('email', '=', email).where('purpose', '=', 'wrong_try').where('created_at', '>', now - SIGNIN_CODE_TTL_MS).executeTakeFirst()
  if (Number(wrong?.n ?? 0) >= MAX_WRONG_TRIES) return null

  const r = await deps.db.updateTable('login_codes').set({ used_at: now })
    .where('code_hash', '=', await signinHash(email, normalizeCode(typedCode))).where('purpose', '=', 'signin')
    .where('used_at', 'is', null).where('expires_at', '>', now).executeTakeFirst()
  if (Number(r.numUpdatedRows) === 0) {
    // Tries are stored for real users only, so guesses at made-up addresses cannot fill the table.
    const known = await deps.db.selectFrom('users').select('id').where('email', '=', email).executeTakeFirst()
    if (known) await deps.db.insertInto('login_codes').values({ code_hash: await hashToken(`wrong:${crypto.randomUUID()}`), email, purpose: 'wrong_try', data: null, created_at: now, expires_at: now + SIGNIN_CODE_TTL_MS, used_at: null }).execute()
    return null
  }
  const user = await deps.db.selectFrom('users').select(['id', 'disabled_at']).where('email', '=', email).executeTakeFirst()
  return user && user.disabled_at === null ? user.id : null
}

/**
 * Checks an email and password. Returns the user id, or null. Wrong tries count with wrong sign-in
 * codes, so the same 5-tries limit covers both ways in. An unknown email takes as long as a wrong password.
 */
export async function usePassword(deps: CodeDeps, typedEmail: string, password: string): Promise<string | null> {
  const email = normalizeEmail(typedEmail)
  const now = deps.now()
  const wrong = await deps.db.selectFrom('login_codes').select((eb) => eb.fn.countAll().as('n'))
    .where('email', '=', email).where('purpose', '=', 'wrong_try').where('created_at', '>', now - SIGNIN_CODE_TTL_MS).executeTakeFirst()
  if (Number(wrong?.n ?? 0) >= MAX_WRONG_TRIES) return null
  const user = await deps.db.selectFrom('users').select(['id', 'disabled_at', 'password_hash']).where('email', '=', email).executeTakeFirst()
  if (!(await verifyPassword(password, user?.password_hash ?? null))) {
    if (user) await deps.db.insertInto('login_codes').values({ code_hash: await hashToken(`wrong:${crypto.randomUUID()}`), email, purpose: 'wrong_try', data: null, created_at: now, expires_at: now + SIGNIN_CODE_TTL_MS, used_at: null }).execute()
    return null
  }
  return user && user.disabled_at === null ? user.id : null
}

// OIDC sign-in. The state is stored as a hash, with the PKCE verifier and nonce, and works once.
// Same length as a sign-in code: long enough to finish signing in at the provider.
export const OIDC_STATE_TTL_MS = 10 * 60 * 1000

const oidcStateHash = (provider: string, state: string) => hashToken(`oidc:${provider}:${state}`)

/** Stores a new state and returns what the provider URL needs. */
export async function createOidcState(deps: CodeDeps, provider: string): Promise<{ state: string; codeVerifier: string; nonce: string; browser: string } | null> {
  const now = deps.now()
  // Each start stores a row, and anyone can start one. The limit keeps the table small.
  const recent = await deps.db.selectFrom('login_codes').select((eb) => eb.fn.countAll().as('n'))
    .where('purpose', '=', 'oidc_state').where('created_at', '>', now - 60_000).executeTakeFirst()
  if (Number(recent?.n ?? 0) >= MAX_OIDC_STARTS_PER_MINUTE) return null
  // `browser` goes into a cookie. Its hash is stored, so only the browser that started can finish.
  const made = { state: randomValue(), codeVerifier: randomValue(), nonce: randomValue(), browser: randomValue() }
  await deps.db.insertInto('login_codes').values({
    code_hash: await oidcStateHash(provider, made.state), email: '', purpose: 'oidc_state',
    data: JSON.stringify({ provider, codeVerifier: made.codeVerifier, nonce: made.nonce, browserHash: await hashToken(`oidc-browser:${made.browser}`) }),
    created_at: now, expires_at: now + OIDC_STATE_TTL_MS, used_at: null,
  }).execute()
  return made
}

/** Marks the state used and returns its stored values. Null when it is unknown, expired, or already used. */
export async function useOidcState(deps: CodeDeps, provider: string, state: string, browser: string | undefined): Promise<{ codeVerifier: string; nonce: string } | null> {
  const now = deps.now()
  const hash = await oidcStateHash(provider, state)
  const r = await deps.db.updateTable('login_codes').set({ used_at: now })
    .where('code_hash', '=', hash).where('purpose', '=', 'oidc_state')
    .where('used_at', 'is', null).where('expires_at', '>', now).executeTakeFirst()
  if (Number(r.numUpdatedRows) === 0) return null
  const row = await deps.db.selectFrom('login_codes').select('data').where('code_hash', '=', hash).executeTakeFirst()
  try {
    const d = JSON.parse(row?.data ?? '') as { codeVerifier?: unknown; nonce?: unknown; browserHash?: unknown }
    // A callback opened in another browser has no cookie, or another one. That browser is refused.
    if (!browser || d.browserHash !== await hashToken(`oidc-browser:${browser}`)) return null
    return typeof d.codeVerifier === 'string' && typeof d.nonce === 'string' ? { codeVerifier: d.codeVerifier, nonce: d.nonce } : null
  } catch { return null }
}

/** The id of the enabled user with this email (any case), or null. */
export async function enabledUserIdByEmail(db: Db, typedEmail: string): Promise<string | null> {
  const user = await db.selectFrom('users').select(['id', 'disabled_at']).where('email', '=', normalizeEmail(typedEmail)).executeTakeFirst()
  return user && user.disabled_at === null ? user.id : null
}
