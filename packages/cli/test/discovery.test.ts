import { describe, expect, it } from 'vitest'
import { run } from '../src/main.ts'
import { json, makeEnv, signIn } from './helpers.ts'

const me = json({ user: { email: 'a@example.com', role: 'engineer' }, grant: { allowedNamespaces: ['billing.*'], allowedTiers: ['fast-cheap', 'smartest'], maxTtlHours: 8 } })
const tmpToken = json({ token: 'gw_TMPTOKEN', id: 'tok_1', expires_at: 1 }, 201)
const models = json({ object: 'list', data: [
  { id: 'openai/gpt-x', provider: 'openrouter', context_window: 128000, input_price: 0.15, output_price: 0.6, is_free: false },
  { id: 'free/model-y', provider: 'openrouter', context_window: 8000, input_price: 0, output_price: 0, is_free: true },
] })

describe('gw models', () => {
  it('makes a short-lived token from the grant, then lists models as a table', async () => {
    const t = makeEnv({ 'GET /admin/api/me': me, 'POST /admin/api/tokens/mine': tmpToken, 'GET /v1/models': models })
    signIn(t.env)
    expect(await run(['models'], t.env)).toBe(0)
    const mk = t.calls.find((c) => c.path === '/admin/api/tokens/mine')!
    expect(mk.body).toEqual({ label: 'gw cli discovery', allowedNamespaces: ['billing.*'], allowedTiers: ['fast-cheap', 'smartest'], expiresInHours: 0.25 })
    const list = t.calls.find((c) => c.path === '/v1/models')!
    expect(list.headers.get('authorization')).toBe('Bearer gw_TMPTOKEN')
    const lines = t.out().trimEnd().split('\n')
    expect(lines[0]).toMatch(/^ID\s+PROVIDER\s+CONTEXT/)
    expect(lines[1]).toContain('openai/gpt-x')
    expect(lines[2]).toContain('free/model-y')
    // Columns line up.
    expect(lines[1]!.indexOf('openrouter')).toBe(lines[0]!.indexOf('PROVIDER'))
    expect(t.out() + t.err()).not.toContain('gw_TMPTOKEN')
  })

  it('prints the model list as JSON with --json', async () => {
    const t = makeEnv({ 'GET /admin/api/me': me, 'POST /admin/api/tokens/mine': tmpToken, 'GET /v1/models': models })
    signIn(t.env)
    expect(await run(['models', '--json'], t.env)).toBe(0)
    expect(JSON.parse(t.out())).toHaveLength(2)
  })

  it('stops with the grant message when the user has no grant', async () => {
    const t = makeEnv({ 'GET /admin/api/me': json({ user: { email: 'a@example.com' }, grant: null }) })
    signIn(t.env)
    expect(await run(['models'], t.env)).toBe(1)
    expect(t.err()).toContain('grant')
  })

  it('prints the gateway error for a refused call', async () => {
    const err = { error: { code: 'token_invalid', message: 'No valid gateway token.', fix: 'Send a token.' } }
    const t = makeEnv({ 'GET /admin/api/me': me, 'POST /admin/api/tokens/mine': tmpToken, 'GET /v1/models': json(err, 401) })
    signIn(t.env)
    expect(await run(['models'], t.env)).toBe(1)
    expect(t.err()).toContain('No valid gateway token.')
    expect(t.err()).toContain('Send a token.')
  })

  it('revokes the discovery token after listing models', async () => {
    const t = makeEnv({ 'GET /admin/api/me': me, 'POST /admin/api/tokens/mine': tmpToken, 'GET /v1/models': models, 'POST /admin/api/tokens/tok_1/revoke': json({}) })
    signIn(t.env)
    expect(await run(['models'], t.env)).toBe(0)
    const revoke = t.calls.find((c) => c.path === '/admin/api/tokens/tok_1/revoke')!
    expect(revoke.method).toBe('POST')
  })

  it('revokes the discovery token even when /v1/models answers 401', async () => {
    const err = { error: { code: 'token_invalid', message: 'No valid gateway token.', fix: 'Send a token.' } }
    const t = makeEnv({ 'GET /admin/api/me': me, 'POST /admin/api/tokens/mine': tmpToken, 'GET /v1/models': json(err, 401) })
    signIn(t.env)
    expect(await run(['models'], t.env)).toBe(1)
    const revoke = t.calls.find((c) => c.path === '/admin/api/tokens/tok_1/revoke')!
    expect(revoke.method).toBe('POST')
  })
})

describe('gw tiers', () => {
  const tiers = json({ namespace: 'billing.x', tiers: [
    { tier: 'fast-cheap', model: 'openai/gpt-x', fallbacks: ['free/model-y', 'b/c'] },
    { tier: 'smartest', model: null, fallbacks: [] },
  ] })

  it('asks for one namespace and limits the token to it', async () => {
    const t = makeEnv({ 'GET /admin/api/me': me, 'POST /admin/api/tokens/mine': tmpToken, 'GET /v1/tiers?namespace=billing.x': tiers })
    signIn(t.env)
    expect(await run(['tiers', '--namespace', 'billing.x'], t.env)).toBe(0)
    expect(t.calls.find((c) => c.path === '/admin/api/tokens/mine')!.body.allowedNamespaces).toEqual(['billing.x'])
    const lines = t.out().trimEnd().split('\n')
    expect(lines[0]).toMatch(/^TIER\s+MODEL\s+FALLBACKS/)
    expect(lines[1]).toContain('free/model-y, b/c')
    expect(lines[2]).toContain('none')
  })

  it('works without a namespace and prints JSON with --json', async () => {
    const t = makeEnv({ 'GET /admin/api/me': me, 'POST /admin/api/tokens/mine': tmpToken, 'GET /v1/tiers': tiers })
    signIn(t.env)
    expect(await run(['tiers', '--json'], t.env)).toBe(0)
    expect(JSON.parse(t.out())).toHaveLength(2)
  })
})
