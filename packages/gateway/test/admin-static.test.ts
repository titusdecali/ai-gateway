import { expect, test } from 'vitest'
import { createApp } from '../src/app'
import { makeDeps } from './helpers'

const files = new Map<string, { body: Uint8Array | string; contentType: string }>([
  ['index.html', { body: '<html>app</html>', contentType: 'text/html; charset=utf-8' }],
  ['assets/app.js', { body: 'console.log(1)', contentType: 'text/javascript; charset=utf-8' }],
  ['secret.txt', { body: 'secret', contentType: 'text/plain' }],
])
const dashboard = { read: async (path: string) => files.get(path) ?? null }

async function appWith(withDashboard: boolean) {
  const { deps } = await makeDeps()
  return createApp(deps, withDashboard ? { dashboard } : {})
}

test('/admin and /admin/logs serve index.html with no-cache', async () => {
  const app = await appWith(true)
  for (const path of ['/admin', '/admin/', '/admin/logs', '/admin/tokens/new']) {
    const res = await app.request(path)
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('<html>app</html>')
    expect(res.headers.get('content-type')).toContain('text/html')
    expect(res.headers.get('cache-control')).toBe('no-cache')
  }
})

test('an asset is served with a one-year immutable cache header', async () => {
  const res = await (await appWith(true)).request('/admin/assets/app.js')
  expect(res.status).toBe(200)
  expect(await res.text()).toBe('console.log(1)')
  expect(res.headers.get('content-type')).toContain('text/javascript')
  expect(res.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
})

test('a file outside assets/ has no immutable header', async () => {
  const res = await (await appWith(true)).request('/admin/secret.txt')
  expect(res.status).toBe(200)
  expect(res.headers.get('cache-control')).not.toContain('immutable')
})

test('a missing asset is 404, not index.html', async () => {
  const res = await (await appWith(true)).request('/admin/assets/missing.js')
  expect(res.status).toBe(404)
  expect(await res.text()).not.toContain('app')
})

test('path traversal is refused, encoded or not', async () => {
  const app = await appWith(true)
  const paths = [
    '/admin/../secret.txt', '/admin/assets/../../secret.txt',
    '/admin/%2e%2e/secret.txt', '/admin/%2E%2E/secret.txt', '/admin/..%2fsecret.txt', '/admin/..%2Fsecret.txt',
    '/admin/assets/%2e%2e%2f%2e%2e%2fsecret.txt', '/admin/assets%2f..%2fsecret.txt',
    '/admin/..%5csecret.txt', '/admin/assets%5capp.js', '/admin/app.js%00.txt',
    '/admin//secret.txt', '/admin/%2fsecret.txt', '/admin/%zz',
  ]
  for (const path of paths) {
    const res = await app.request(path)
    expect([400, 404], path).toContain(res.status)
    expect(await res.text(), path).not.toContain('secret')
    // The URL parser resolves dot segments (also %2e%2e) before routing, so those paths leave /admin and never reach the dashboard.
    // A path that does reach it is refused with 400 and carries the headers.
    if (res.status === 400) expect(res.headers.get('content-security-policy'), path).toBeTruthy()
  }
})

test('security headers are on every /admin response', async () => {
  const app = await appWith(true)
  for (const path of ['/admin', '/admin/assets/app.js', '/admin/assets/missing.js', '/admin/..%2fx']) {
    const res = await app.request(path)
    expect(res.headers.get('content-security-policy'), path).toBe("default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'")
    expect(res.headers.get('x-content-type-options'), path).toBe('nosniff')
    expect(res.headers.get('referrer-policy'), path).toBe('same-origin')
  }
})

test('/admin/api routes are not caught by the dashboard routes', async () => {
  const app = await appWith(true)
  const res = await app.request('/admin/api/nothing-here')
  expect(await res.text()).not.toContain('<html>')
  const ok = await app.request('/admin/api/session')
  expect(await ok.text()).not.toContain('<html>')
})

test('the dashboard routes only answer GET', async () => {
  const res = await (await appWith(true)).request('/admin/logs', { method: 'POST' })
  expect(res.status).toBe(404)
})

test('with no dashboard, /admin answers a plain not-built page', async () => {
  const app = await appWith(false)
  for (const path of ['/admin', '/admin/logs']) {
    const res = await app.request(path)
    expect(res.status).toBe(503)
    expect(res.headers.get('content-type')).toContain('text/plain')
    expect(await res.text()).toContain('pnpm --filter @ai-gateway/dashboard build')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
  }
})

test('a dashboard with no index.html also answers the not-built page', async () => {
  const { deps } = await makeDeps()
  const app = createApp(deps, { dashboard: { read: async () => null } })
  const res = await app.request('/admin/logs')
  expect(res.status).toBe(503)
  expect(await res.text()).toContain('not built')
})
