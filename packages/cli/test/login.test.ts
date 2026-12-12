import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { run } from '../src/main.ts'
import { fail, json, makeEnv, NOW, signIn } from './helpers.ts'

const start = json({ deviceCode: 'dev_SECRETCODE', userCode: 'ABCD2345', verifyUrl: 'https://gw.test/admin/cli', intervalSeconds: 2, expiresInSeconds: 600 })
const pending = json({ state: 'pending' })
const approved = json({ state: 'ok', session: 'gws_SESSIONSECRET', expiresAt: NOW + 12 * 3_600_000, user: { email: 'a@example.com', role: 'engineer' } })

describe('gw login', () => {
  it('runs the device flow: two pending answers, then a session', async () => {
    const t = makeEnv({ 'POST /admin/api/cli/login': start, 'POST /admin/api/cli/login/poll': [pending, pending, approved] })
    expect(await run(['login', '--url', 'https://gw.test/'], t.env)).toBe(0)
    expect(t.sleeps).toEqual([2000, 2000])
    expect(t.opened).toEqual(['https://gw.test/admin/cli'])
    const polls = t.calls.filter((c) => c.path.endsWith('/poll'))
    expect(polls).toHaveLength(3)
    expect(polls[0]!.body).toEqual({ deviceCode: 'dev_SECRETCODE' })
    // The admin API wants this header on every request.
    for (const c of t.calls) expect(c.headers.get('x-gw-csrf')).toBe('1')
    // The person sees the code and the address. Nothing secret is printed.
    expect(t.err()).toContain('ABCD2345')
    expect(t.err()).toContain('https://gw.test/admin/cli')
    expect(t.err()).toContain('type this code')
    expect(t.out()).toBe('')
    for (const text of [t.out(), t.err()]) {
      expect(text).not.toContain('gws_SESSIONSECRET')
      expect(text).not.toContain('dev_SECRETCODE')
    }
    const file = join(t.env.configDir, 'session.json')
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ url: 'https://gw.test', session: 'gws_SESSIONSECRET', user: { email: 'a@example.com' } })
    expect(statSync(file).mode & 0o777).toBe(0o600)
  })

  it('does not open the browser with --no-browser', async () => {
    const t = makeEnv({ 'POST /admin/api/cli/login': start, 'POST /admin/api/cli/login/poll': approved })
    expect(await run(['login', '--url', 'https://gw.test', '--no-browser'], t.env)).toBe(0)
    expect(t.opened).toEqual([])
    expect(t.err()).toContain('https://gw.test/admin/cli')
  })

  it('fails when the request expires, and saves nothing', async () => {
    const t = makeEnv({ 'POST /admin/api/cli/login': start, 'POST /admin/api/cli/login/poll': json({ state: 'expired' }) })
    expect(await run(['login', '--url', 'https://gw.test'], t.env)).toBe(1)
    expect(t.err()).toContain('gw login')
    expect(() => readFileSync(join(t.env.configDir, 'session.json'))).toThrow()
  })

  it('stops waiting when the time is up', async () => {
    let clock = NOW
    const t = makeEnv({ 'POST /admin/api/cli/login': start, 'POST /admin/api/cli/login/poll': pending }, {
      now: () => clock, sleep: async (ms) => { clock += ms * 200 },
    })
    expect(await run(['login', '--url', 'https://gw.test'], t.env)).toBe(1)
    expect(t.err()).toContain('too long')
  })

  it('refuses http:// for a remote host, and allows it for localhost or with --insecure-http', async () => {
    const routes = { 'POST /admin/api/cli/login': json({ deviceCode: 'd', userCode: 'ABCD2345', verifyUrl: 'http://gw.test/admin/cli', intervalSeconds: 2 }), 'POST /admin/api/cli/login/poll': approved }
    const bad = makeEnv(routes)
    expect(await run(['login', '--url', 'http://gw.test'], bad.env)).toBe(2)
    expect(bad.err()).toContain('--insecure-http')
    expect(bad.calls).toEqual([])
    const ok = makeEnv(routes)
    expect(await run(['login', '--url', 'http://gw.test', '--insecure-http'], ok.env)).toBe(0)
    for (const host of ['http://localhost:8787', 'http://127.0.0.1:8787', 'http://[::1]:8787']) {
      const t = makeEnv({ 'POST /admin/api/cli/login': json({ deviceCode: 'd', userCode: 'ABCD2345', verifyUrl: `${host}/admin/cli`, intervalSeconds: 2 }), 'POST /admin/api/cli/login/poll': approved })
      expect(await run(['login', '--url', host], t.env), host).toBe(0)
    }
  })

  it('never opens an address that is not on the gateway host', async () => {
    for (const verifyUrl of ['https://evil.test/admin/cli', 'javascript:alert(1)', 'https://gw.test.evil.test/x', 'https://gw.test:444/admin/cli', 'file:///etc/passwd']) {
      const t = makeEnv({ 'POST /admin/api/cli/login': json({ deviceCode: 'd', userCode: 'ABCD2345', verifyUrl, intervalSeconds: 2 }), 'POST /admin/api/cli/login/poll': approved })
      expect(await run(['login', '--url', 'https://gw.test'], t.env), verifyUrl).toBe(0)
      // The address from the gateway is not trusted. The tool uses its own: the gateway address plus /admin/cli.
      expect(t.opened, verifyUrl).toEqual(['https://gw.test/admin/cli'])
      expect(t.err(), verifyUrl).not.toContain(verifyUrl)
      expect(t.err()).toContain('https://gw.test/admin/cli')
    }
  })

  it('strips trailing "/admin" from the URL so the gateway base is clean', async () => {
    const routes = { 'POST /admin/api/cli/login': json({ deviceCode: 'd', userCode: 'ABCD2345', verifyUrl: 'https://gw.example.com/admin/cli', intervalSeconds: 2 }), 'POST /admin/api/cli/login/poll': approved }
    const t = makeEnv(routes)
    expect(await run(['login', '--url', 'https://gw.example.com/admin/'], t.env)).toBe(0)
    // The request goes to the gateway base + path, not /admin/admin/...
    expect(t.calls[0]!.origin).toBe('https://gw.example.com')
    expect(t.calls[0]!.path).toBe('/admin/api/cli/login')
    const file = join(t.env.configDir, 'session.json')
    expect(JSON.parse(readFileSync(file, 'utf8')).url).toBe('https://gw.example.com')
  })

  it('uses the saved address when --url is missing', async () => {
    const t = makeEnv({ 'POST /admin/api/cli/login': start, 'POST /admin/api/cli/login/poll': approved })
    signIn(t.env, { url: 'https://saved.test' })
    expect(await run(['login'], t.env)).toBe(0)
    expect(t.calls[0]!.origin).toBe('https://saved.test')
  })

  it('retries the poll on a network error and succeeds on retry', async () => {
    const t = makeEnv({ 'POST /admin/api/cli/login': start, 'POST /admin/api/cli/login/poll': [fail, approved] })
    expect(await run(['login', '--url', 'https://gw.test'], t.env)).toBe(0)
    expect(t.err()).toContain('Lost the connection to the gateway')
    const polls = t.calls.filter((c) => c.path.endsWith('/poll'))
    expect(polls).toHaveLength(2)
  })
})

describe('gw logout and whoami', () => {
  it('logout deletes the session file', async () => {
    const t = makeEnv()
    signIn(t.env)
    expect(await run(['logout'], t.env)).toBe(0)
    expect(() => readFileSync(join(t.env.configDir, 'session.json'))).toThrow()
    expect(t.err()).not.toContain('gws_')
  })

  it('logout works when nobody is signed in', async () => {
    const t = makeEnv()
    expect(await run(['logout'], t.env)).toBe(0)
  })

  it('logout calls POST /admin/api/signout with the session header and deletes the file', async () => {
    const t = makeEnv({ 'POST /admin/api/signout': json({}) })
    signIn(t.env)
    expect(await run(['logout'], t.env)).toBe(0)
    expect(t.calls.some((c) => c.path === '/admin/api/signout')).toBe(true)
    expect(t.calls.find((c) => c.path === '/admin/api/signout')!.headers.get('authorization')).toBe('Bearer gws_SESSIONSECRET')
    expect(t.err()).toContain('Signed out on this machine and on the gateway.')
    expect(() => readFileSync(join(t.env.configDir, 'session.json'))).toThrow()
  })

  it('logout still deletes the file when fetch throws', async () => {
    const t = makeEnv({})
    signIn(t.env)
    expect(await run(['logout'], t.env)).toBe(0)
    expect(t.err()).toContain('Signed out on this machine. The gateway could not be reached')
    expect(() => readFileSync(join(t.env.configDir, 'session.json'))).toThrow()
  })

  it('whoami prints the user and never the session', async () => {
    const t = makeEnv({ 'GET /admin/api/me': json({ user: { email: 'a@example.com', role: 'engineer' }, grant: { allowedNamespaces: ['billing.*'], allowedTiers: null, maxTtlHours: 8 } }) })
    signIn(t.env)
    expect(await run(['whoami'], t.env)).toBe(0)
    expect(t.out()).toContain('a@example.com')
    expect(t.out()).toContain('engineer')
    expect(t.out()).toContain('billing.*')
    expect(t.out() + t.err()).not.toContain('gws_SESSIONSECRET')
    expect(t.calls[0]!.headers.get('authorization')).toBe('Bearer gws_SESSIONSECRET')
  })
})
