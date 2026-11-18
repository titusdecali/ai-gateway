import type { Context, Hono } from 'hono'

/** A file of the built dashboard. */
export interface DashboardFile { body: Uint8Array | string; contentType: string }

/** Returns a file by its path inside the build folder (no leading slash), or null. */
export interface Dashboard { read(path: string): Promise<DashboardFile | null> }

const SECURITY_HEADERS: Record<string, string> = {
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
}

const IMMUTABLE = 'public, max-age=31536000, immutable'
const NOT_BUILT = 'The admin dashboard is not built. Run `pnpm --filter @ai-gateway/dashboard build`, then restart the gateway.\n'

/**
 * Returns the file path inside the build folder, or null when the path is unsafe.
 * The check runs on the decoded path, so %2e%2e and ..%2f are caught.
 */
function safePath(urlPath: string): string | null {
  let rest = urlPath.replace(/^\/admin\/?/, '')
  try { rest = decodeURIComponent(rest) } catch { return null }
  if (rest.startsWith('/') || rest.includes('\\') || rest.includes('\0')) return null
  if (rest.split('/').includes('..')) return null
  return rest
}

async function serve(c: Context, dashboard: Dashboard | undefined): Promise<Response> {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) c.header(k, v)

  const path = safePath(c.req.path)
  if (path === null) return c.text('Bad path.\n', 400)

  if (dashboard) {
    const last = path.split('/').pop() ?? ''
    // A path with a file extension is a file. Any other path is a page of the app.
    if (last.includes('.')) {
      const file = await dashboard.read(path)
      if (!file) return c.text('Not found.\n', 404)
      c.header('Content-Type', file.contentType)
      c.header('Cache-Control', path.startsWith('assets/') ? IMMUTABLE : 'no-cache')
      return c.body(file.body as string)
    }
    const index = await dashboard.read('index.html')
    if (index) {
      c.header('Content-Type', index.contentType)
      c.header('Cache-Control', 'no-cache')
      return c.body(index.body as string)
    }
  }
  return c.text(NOT_BUILT, 503)
}

/** Adds GET /admin and GET /admin/* (not /admin/api). Mount it after the admin API. */
export function mountDashboard(app: Hono, dashboard: Dashboard | undefined): void {
  const handler = (c: Context, next: () => Promise<void>) => {
    if (c.req.path === '/admin/api' || c.req.path.startsWith('/admin/api/')) return next()
    return serve(c, dashboard)
  }
  app.get('/admin', handler)
  app.get('/admin/*', handler)
}
