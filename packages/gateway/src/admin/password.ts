// Password sign-in. A password is kept only as a PBKDF2-SHA256 hash with its own salt.
// Format: "pbkdf2$<iterations>$<salt base64>$<hash base64>". The iterations are stored, so they can be raised later.

// Cloudflare Workers refuse PBKDF2 above 100,000 iterations. The same number runs on every host.
export const PBKDF2_ITERATIONS = 100_000
// Long enough to stop guessing with the 5-tries limit; short enough that people do not give up.
// The setup screen offers a generated password, which is far longer.
export const MIN_PASSWORD_LENGTH = 10
export const MAX_PASSWORD_LENGTH = 200
const SALT_BYTES = 16
const HASH_BITS = 256

const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))

async function derive(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits'])
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, HASH_BITS))
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES))
  return `pbkdf2$${PBKDF2_ITERATIONS}$${b64(salt)}$${b64(await derive(password, salt, PBKDF2_ITERATIONS))}`
}

/** True when the password matches the stored hash. A null or broken hash never matches. */
export async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  const parts = stored?.split('$')
  if (!parts || parts.length !== 4 || parts[0] !== 'pbkdf2') {
    // Same work as a real check, so a missing account takes as long as a wrong password.
    await derive(password, new Uint8Array(SALT_BYTES), PBKDF2_ITERATIONS)
    return false
  }
  const iterations = Number(parts[1])
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > PBKDF2_ITERATIONS) return false
  let salt: Uint8Array<ArrayBuffer>, want: Uint8Array
  try { salt = unb64(parts[2]!); want = unb64(parts[3]!) } catch { return false }
  const got = await derive(password, salt, iterations)
  if (got.length !== want.length) return false
  let diff = 0
  for (let i = 0; i < got.length; i++) diff |= got[i]! ^ want[i]!
  return diff === 0
}
