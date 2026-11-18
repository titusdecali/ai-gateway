import { decodeIdToken, Google, MicrosoftEntraId, Okta, type OAuth2Tokens } from 'arctic'
import type { OidcSettings } from '../config'
import type { OidcClaims, OidcClient } from './oidc-types'

// Real sign-in clients on top of Arctic. Arctic takes no custom fetch, so tests use a fake OidcClient.
// Arctic uses only web-standard APIs (fetch, crypto), so this runs on Node and on Workers.

const SCOPES = ['openid', 'email', 'profile']

/** The address the provider sends the browser back to. It must match the one set at the provider. */
export const oidcRedirectUri = (publicUrl: string, provider: string) => `${publicUrl.replace(/\/+$/, '')}/admin/api/signin/oidc/${provider}/callback`

type Claims = Record<string, unknown>
const text = (v: unknown) => (typeof v === 'string' && v !== '' ? v : null)
// Google and Okta send email_verified as a boolean. Some older tokens send the text "true".
const isTrue = (v: unknown) => v === true || v === 'true'

/**
 * Reads the ID token that came straight from the provider's token endpoint over TLS, so its
 * signature is not checked (OIDC Core 3.1.3.7 allows this). The audience and nonce are checked.
 */
function readIdToken(tokens: OAuth2Tokens, expect: Expected): Claims {
  return checkIdClaims(decodeIdToken(tokens.idToken()) as Claims, expect, Date.now())
}

export interface Expected {
  clientId: string
  nonce: string
  /** True when the token's `iss` claim is the provider this client talks to. */
  issuerOk: (iss: string) => boolean
}

/** The checks OIDC Core 3.1.3.7 asks for on an ID token: issuer, audience, authorized party, expiry, nonce. */
export function checkIdClaims(claims: Claims, expect: Expected, nowMs: number): Claims {
  if (typeof claims.iss !== 'string' || !expect.issuerOk(claims.iss)) throw new Error('ID token issuer does not match')
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud]
  if (!aud.includes(expect.clientId)) throw new Error('ID token audience does not match')
  if (aud.length > 1 && claims.azp !== expect.clientId) throw new Error('ID token authorized party does not match')
  if (typeof claims.exp !== 'number' || claims.exp * 1000 <= nowMs) throw new Error('ID token has expired')
  if (claims.nonce !== expect.nonce) throw new Error('ID token nonce does not match')
  return claims
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const googleIssuerOk = (iss: string) => iss === 'https://accounts.google.com' || iss === 'accounts.google.com'
export const oktaIssuerOk = (domain: string) => (iss: string) => iss === `https://${domain}`
/**
 * Entra ID puts the tenant's id in the issuer. When the config holds the id, it must match.
 * When the config holds the tenant's domain name, only the form of the issuer can be checked.
 */
export const microsoftIssuerOk = (tenant: string) => (iss: string) =>
  GUID.test(tenant) ? iss.toLowerCase() === `https://login.microsoftonline.com/${tenant.toLowerCase()}/v2.0` : /^https:\/\/login\.microsoftonline\.com\/[0-9a-f-]{36}\/v2\.0$/i.test(iss)

/** The claims of a Microsoft ID token as the gateway uses them. */
export function microsoftClaims(claims: Claims): OidcClaims {
  // Entra ID does not verify the `email` claim by default. It is trusted only when the optional
  // claim `xms_edov` says the address's domain is verified by the tenant. The Entra app must be
  // set to send the optional claims `email` and `xms_edov`.
  const email = text(claims.email)
  return { email, emailVerified: email !== null && isTrue(claims.xms_edov), name: text(claims.name) }
}

const withNonce = (url: URL, nonce: string) => { url.searchParams.set('nonce', nonce); return url }

export function googleClient(s: NonNullable<OidcSettings['google']>, redirectUri: string): OidcClient {
  const arctic = new Google(s.clientId, s.clientSecret, redirectUri)
  return {
    authUrl: (state, verifier, nonce) => withNonce(arctic.createAuthorizationURL(state, verifier, SCOPES), nonce),
    async exchange(code, verifier, nonce): Promise<OidcClaims> {
      const claims = readIdToken(await arctic.validateAuthorizationCode(code, verifier), { clientId: s.clientId, nonce, issuerOk: googleIssuerOk })
      return { email: text(claims.email), emailVerified: isTrue(claims.email_verified), name: text(claims.name) }
    },
  }
}

export function oktaClient(s: NonNullable<OidcSettings['okta']>, redirectUri: string): OidcClient {
  // null: the org authorization server, which Okta's sign-in widget and OIDC apps use by default.
  const arctic = new Okta(s.domain, null, s.clientId, s.clientSecret, redirectUri)
  return {
    authUrl: (state, verifier, nonce) => withNonce(arctic.createAuthorizationURL(state, verifier, SCOPES), nonce),
    async exchange(code, verifier, nonce): Promise<OidcClaims> {
      const claims = readIdToken(await arctic.validateAuthorizationCode(code, verifier), { clientId: s.clientId, nonce, issuerOk: oktaIssuerOk(s.domain) })
      return { email: text(claims.email), emailVerified: isTrue(claims.email_verified), name: text(claims.name) }
    },
  }
}

export function microsoftClient(s: NonNullable<OidcSettings['microsoft']>, redirectUri: string): OidcClient {
  const arctic = new MicrosoftEntraId(s.tenant, s.clientId, s.clientSecret, redirectUri)
  return {
    authUrl: (state, verifier, nonce) => withNonce(arctic.createAuthorizationURL(state, verifier, SCOPES), nonce),
    async exchange(code, verifier, nonce): Promise<OidcClaims> {
      return microsoftClaims(readIdToken(await arctic.validateAuthorizationCode(code, verifier), { clientId: s.clientId, nonce, issuerOk: microsoftIssuerOk(s.tenant) }))
    },
  }
}

/** One client per configured provider. */
export function buildOidcClients(settings: OidcSettings, publicUrl: string): Record<string, OidcClient> {
  const out: Record<string, OidcClient> = {}
  if (settings.google) out.google = googleClient(settings.google, oidcRedirectUri(publicUrl, 'google'))
  if (settings.microsoft) out.microsoft = microsoftClient(settings.microsoft, oidcRedirectUri(publicUrl, 'microsoft'))
  if (settings.okta) out.okta = oktaClient(settings.okta, oidcRedirectUri(publicUrl, 'okta'))
  return out
}
