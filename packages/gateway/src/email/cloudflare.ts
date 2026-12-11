// Cloudflare Email Service, through the Worker's `send_email` binding. No API key: the binding is the credential.
// The From domain must be set up for sending in the Cloudflare account (Email Service > Email Sending).
// Docs: https://developers.cloudflare.com/email-service/api/send-emails/workers-api/
import { EmailError, type EmailSender } from './types'

type Address = string | { email: string; name: string }

/** The part of the binding the gateway uses. */
export interface SendEmailBinding {
  send(message: { from: Address; to: Address[]; subject: string; text: string; html: string }): Promise<unknown>
}

/** True for a value that looks like a `send_email` binding. */
export function isSendEmailBinding(v: unknown): v is SendEmailBinding {
  return typeof v === 'object' && v !== null && typeof (v as { send?: unknown }).send === 'function'
}

/** "Name <a@b.c>" becomes a named address; a bare address stays a string. */
export function parseFrom(from: string): Address {
  const m = from.match(/^\s*(.*?)\s*<([^<>]+)>\s*$/)
  if (!m || !m[1]) return m ? m[2]! : from.trim()
  return { name: m[1].replace(/^"(.*)"$/, '$1'), email: m[2]! }
}

export function cloudflareSender(binding: SendEmailBinding): EmailSender {
  return {
    name: 'cloudflare',
    async send(m) {
      try {
        await binding.send({ from: parseFrom(m.from), to: m.to, subject: m.subject, text: m.text, html: m.html })
      } catch (e) {
        // The binding's error code (E_SENDER_DOMAIN_NOT_CONFIGURED and so on) is safe to keep. Its message may not be.
        const code = (e as { code?: unknown }).code
        throw new EmailError(typeof code === 'string' ? `Cloudflare: ${code}` : 'Cloudflare: the message was not accepted')
      }
    },
  }
}
