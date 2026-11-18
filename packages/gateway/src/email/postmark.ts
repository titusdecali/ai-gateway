import { postForEmail } from './http'
import type { EmailSender } from './types'

export function postmarkSender(serverToken: string, fetchFn: typeof fetch): EmailSender {
  return {
    name: 'postmark',
    send: (m) => postForEmail(fetchFn, 'https://api.postmarkapp.com/email', {
      'X-Postmark-Server-Token': serverToken, Accept: 'application/json', 'Content-Type': 'application/json'
    }, JSON.stringify({
      From: m.from, To: m.to.join(','), Subject: m.subject, TextBody: m.text, HtmlBody: m.html, MessageStream: 'outbound'
    }))
  }
}
