import { postForEmail } from './http'
import type { EmailSender } from './types'

export function resendSender(apiKey: string, fetchFn: typeof fetch): EmailSender {
  return {
    name: 'resend',
    send: (m) => postForEmail(fetchFn, 'https://api.resend.com/emails', {
      Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json'
    }, JSON.stringify({ from: m.from, to: m.to, subject: m.subject, text: m.text, html: m.html }))
  }
}
