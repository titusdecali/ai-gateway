import { describe, expect, it } from 'vitest'
import { run } from '../src/main.ts'
import { parseTtl } from '../src/commands/token.ts'
import { json, makeEnv, NOW, signIn } from './helpers.ts'

const made = json({ id: 't1', label: 'gw cli', token: 'gw_TOKENVALUE', expires_at: NOW + 8 * 3_600_000 }, 201)

describe('gw token', () => {
  it('writes only the token and a newline to standard output', async () => {
    const t = makeEnv({ 'POST /admin/api/tokens/mine': made })
    signIn(t.env)
    expect(await run(['token', '--namespace', 'billing.*', '--namespace', 'ops', '--tier', 'fast-cheap', '--ttl', '8h'], t.env)).toBe(0)
    expect(t.out()).toBe('gw_TOKENVALUE\n')
    expect(t.err()).not.toContain('gw_TOKENVALUE')
    expect(t.calls[0]!.headers.get('authorization')).toBe('Bearer gws_SESSIONSECRET')
    expect(t.calls[0]!.headers.get('x-gw-csrf')).toBe('1')
    expect(t.calls[0]!.body).toEqual({ label: 'gw cli', allowedNamespaces: ['billing.*', 'ops'], allowedTiers: ['fast-cheap'], expiresInHours: 8 })
  })

  it('sends only what was asked for', async () => {
    const t = makeEnv({ 'POST /admin/api/tokens/mine': made })
    signIn(t.env)
    await run(['token', '--namespace', 'a', '--label', 'my laptop'], t.env)
    expect(t.calls[0]!.body).toEqual({ label: 'my laptop', allowedNamespaces: ['a'] })
  })

  it('prints JSON with token and expiresAt for --json', async () => {
    const t = makeEnv({ 'POST /admin/api/tokens/mine': made })
    signIn(t.env)
    expect(await run(['token', '--namespace', 'a', '--json'], t.env)).toBe(0)
    expect(JSON.parse(t.out())).toEqual({ token: 'gw_TOKENVALUE', expiresAt: NOW + 8 * 3_600_000 })
    expect(t.out().endsWith('\n')).toBe(true)
  })

  it('says to run gw login when there is no session', async () => {
    const t = makeEnv()
    expect(await run(['token', '--namespace', 'a'], t.env)).toBe(1)
    expect(t.err()).toContain('gw login')
    expect(t.calls).toEqual([])
    expect(t.out()).toBe('')
  })

  it('says to run gw login when the session has expired', async () => {
    const t = makeEnv()
    signIn(t.env, { expiresAt: NOW - 1 })
    expect(await run(['token', '--namespace', 'a'], t.env)).toBe(1)
    expect(t.err()).toContain('gw login')
    expect(t.calls).toEqual([])
  })

  it('prints the message and the fix from an API error', async () => {
    const body = { error: { code: 'forbidden', message: 'Your grant does not cover the namespace "x".', fix: 'You may use: billing.*.' } }
    const t = makeEnv({ 'POST /admin/api/tokens/mine': json(body, 403) })
    signIn(t.env)
    expect(await run(['token', '--namespace', 'x'], t.env)).toBe(1)
    expect(t.err()).toContain('Your grant does not cover the namespace "x".')
    expect(t.err()).toContain('You may use: billing.*.')
    expect(t.out()).toBe('')
  })

  it('does not print a body that is not the gateway error shape', async () => {
    const t = makeEnv({ 'POST /admin/api/tokens/mine': () => new Response('<html>secret page</html>', { status: 502 }) })
    signIn(t.env)
    expect(await run(['token', '--namespace', 'x'], t.env)).toBe(1)
    expect(t.err()).toContain('502')
    expect(t.err()).not.toContain('secret page')
  })
})

describe('parseTtl', () => {
  it.each([['30m', 0.5], ['8h', 8], ['2d', 48], ['90m', 1.5], ['1h', 1]])('reads %s as %s hours', (text, hours) => {
    expect(parseTtl(text)).toBe(hours)
  })
  it.each(['', '8', 'h', '0h', '-1h', '1.5h', '8x', '8 h', '8hh', 'abc'])('refuses "%s"', (text) => {
    expect(() => parseTtl(text)).toThrow(/ttl/i)
  })
})
