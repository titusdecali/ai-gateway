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

/**
 * Reads the ID token that came straight from the provider's token endpoint over TLS, so its
 * signature is not checked (OIDC Core 3.1.3.7 allows this). The audience and nonce are checked.
 */
function readIdToken(tokens: OAuth2Tokens, clientId: string, nonce: string): Claims {
  const claims = decodeIdToken(tokens.idToken()) as Claims
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud]
  if (!aud.includes(clientId)) throw new Error('ID token audience does not match')
  if (claims.nonce !== nonce) throw new Error('ID token nonce does not match')
  return claims
}

const withNonce = (url: URL, nonce: string) => { url.searchParams.set('nonce', nonce); return url }
// Google and Okta send email_verified as a boolean. Some older tokens send the text "true".
const isTrue = (v: unknown) => v === true || v === 'true'

export function googleClient(s: NonNullable<OidcSettings['google']>, redirectUri: string): OidcClient {
  const arctic = new Google(s.clientId, s.clientSecret, redirectUri)
  return {
    authUrl: (state, verifier, nonce) => withNonce(arctic.createAuthorizationURL(state, verifier, SCOPES), nonce),
    async exchange(code, verifier, nonce): Promise<OidcClaims> {
      const claims = readIdToken(await arctic.validateAuthorizationCode(code, verifier), s.clientId, nonce)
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
      const claims = readIdToken(await arctic.validateAuthorizationCode(code, verifier), s.clientId, nonce)
      return { email: text(claims.email), emailVerified: isTrue(claims.email_verified), name: text(claims.name) }
    },
  }
}

export function microsoftClient(s: NonNullable<OidcSettings['microsoft']>, redirectUri: string): OidcClient {
  const arctic = new MicrosoftEntraId(s.tenant, s.clientId, s.clientSecret, redirectUri)
  return {
    authUrl: (state, verifier, nonce) => withNonce(arctic.createAuthorizationURL(state, verifier, SCOPES), nonce),
    async exchange(code, verifier, nonce): Promise<OidcClaims> {
      const claims = readIdToken(await arctic.validateAuthorizationCode(code, verifier), s.clientId, nonce)
      // Entra ID sends no email_verified claim. With one named tenant (the config refuses
      // common/organizations/consumers), a present email claim is an address of that tenant.
      const email = text(claims.email)
      return { email, emailVerified: email !== null, name: text(claims.name) }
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
