import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { extname, join, resolve } from 'node:path'
import type { Dashboard } from './admin/static'
import { pickHttpSender, type EmailEnv, type EmailSender } from './email/index'
import { smtpSender } from './email/smtp'

// Parts that every entry point needs: the long-running server (server.ts) and the Vercel function (vercel.ts).

/** Sender order: Resend, Postmark, SMTP, SES. pickHttpSender never returns SMTP, so SMTP is placed here. */
export function pickSender(env: EmailEnv, fetchFn: typeof fetch): EmailSender | null {
  if (env.resendApiKey || env.postmarkServerToken) return pickHttpSender({ resendApiKey: env.resendApiKey, postmarkServerToken: env.postmarkServerToken }, fetchFn)
  if (env.smtpUrl) return smtpSender(env.smtpUrl)
  return pickHttpSender({ ses: env.ses }, fetchFn)
}

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.map': 'application/json', '.txt': 'text/plain; charset=utf-8',
}

/** The built dashboard in a folder, or undefined while the folder is missing. */
export function dashboardFromDir(dir: string): Dashboard | undefined {
  if (!existsSync(dir)) return undefined
  return {
    async read(path) {
      // The path is already checked. This second check keeps a bug there from reaching the disk.
      const file = resolve(dir, path)
      if (!file.startsWith(join(dir, '/'))) return null
      try {
        return { body: new Uint8Array(await readFile(file)), contentType: CONTENT_TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream' }
      } catch { return null }
    },
  }
}
