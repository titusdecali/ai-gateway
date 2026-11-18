/** What the gateway needs from an ID token. */
export interface OidcClaims { email: string | null; emailVerified: boolean; name: string | null }

/**
 * One OIDC sign-in provider. The real clients wrap a library. Tests use a fake.
 * No method returns or logs a client secret.
 */
export interface OidcClient {
  /** The URL the browser is sent to. */
  authUrl(state: string, codeVerifier: string, nonce: string): URL
  /** Trades the code from the callback for the ID token claims. Throws on any failure. */
  exchange(code: string, codeVerifier: string, nonce: string): Promise<OidcClaims>
}
