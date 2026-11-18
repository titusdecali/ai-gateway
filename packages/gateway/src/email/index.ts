// Must not import ./smtp: this file runs on Cloudflare Workers.
import { postmarkSender } from './postmark'
import { resendSender } from './resend'
import { sesSender, type SesCredentials } from './ses'
import type { EmailSender } from './types'

export type { EmailMessage, EmailSender } from './types'
export { EmailError } from './types'

/** Email settings read from the environment. Each field is set only when its variable is set. */
export interface EmailEnv {
  resendApiKey?: string
  postmarkServerToken?: string
  smtpUrl?: string
  ses?: SesCredentials
}

/** The first HTTP provider that has a credential: Resend, Postmark, SES. SMTP is never picked here. */
export function pickHttpSender(env: EmailEnv, fetchFn: typeof fetch): EmailSender | null {
  if (env.resendApiKey) return resendSender(env.resendApiKey, fetchFn)
  if (env.postmarkServerToken) return postmarkSender(env.postmarkServerToken, fetchFn)
  if (env.ses) return sesSender(env.ses, fetchFn)
  return null
}
