// Node only. Only src/server.ts may import this file. It needs a TCP socket, so it cannot run on Workers.
import nodemailer from 'nodemailer'
import { EmailError, type EmailSender } from './types'

export function smtpSender(url: string): EmailSender {
  const transport = nodemailer.createTransport(url)
  return {
    name: 'smtp',
    async send(m) {
      try {
        await transport.sendMail({ from: m.from, to: m.to, subject: m.subject, text: m.text, html: m.html })
      } catch (e) {
        // The error name only. The message can hold the server answer or the URL.
        throw new EmailError(e instanceof Error && e.name ? e.name : 'smtp error')
      }
    }
  }
}
