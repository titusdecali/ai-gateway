const STATUS = {
  envelope_invalid: 400, namespace_missing: 400, namespace_not_registered: 400,
  tier_and_model_both_set: 400, tier_unknown: 400,
  token_invalid: 401, token_expired: 401,
  token_scope_denied: 403, model_not_allowed: 403, rule_blocked: 403,
  request_id_reused: 409, budget_exceeded: 429,
  provider_error: 502, no_model_available: 503,
  internal_error: 500, not_found: 404,
  // Admin API.
  not_signed_in: 401, forbidden: 403, csrf: 403, invalid_input: 400, rate_limited: 429, setup_done: 409, conflict: 409,
  // The email service refused or could not be reached during a test send.
  email_failed: 502,
} as const

export type ErrorCode = keyof typeof STATUS

export class GatewayError extends Error {
  readonly status: number
  constructor(readonly code: ErrorCode, message: string, readonly fix: string) {
    super(message)
    this.name = 'GatewayError'
    this.status = STATUS[code]
  }
}

export function fail(code: ErrorCode, message: string, fix: string): GatewayError {
  return new GatewayError(code, message, fix)
}

export function errorBody(e: GatewayError) {
  return { error: { code: e.code, message: e.message, fix: e.fix } }
}

// Prints the error name and message only. A database driver error can carry row values,
// so the whole error object is never printed.
export function describeError(e: unknown): string {
  return e instanceof Error ? `${e.name}: ${e.message}` : 'a value that is not an Error was thrown'
}
