import { AwsClient } from 'aws4fetch'
import { postForEmail } from './http'
import { EmailError, type EmailSender } from './types'

export interface SesCredentials { accessKeyId: string; secretAccessKey: string; sessionToken?: string; region: string }

// The region goes into the host name, so only plain region names are allowed.
const REGION_NAME = /^[a-z0-9-]+$/

export function sesSender(c: SesCredentials, fetchFn: typeof fetch): EmailSender {
  // retries: 0 because we sign only. The request itself goes through the injected fetch.
  const aws = new AwsClient({
    accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey, sessionToken: c.sessionToken,
    service: 'ses', region: c.region, retries: 0
  })
  return {
    name: 'ses',
    async send(m) {
      if (!REGION_NAME.test(c.region)) throw new EmailError('invalid region')
      const url = `https://email.${c.region}.amazonaws.com/v2/email/outbound-emails`
      const body = JSON.stringify({
        FromEmailAddress: m.from,
        Destination: { ToAddresses: m.to },
        Content: { Simple: { Subject: { Data: m.subject }, Body: { Text: { Data: m.text }, Html: { Data: m.html } } } }
      })
      let signed: Request
      try {
        signed = await aws.sign(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body })
      } catch {
        throw new EmailError('signing error')
      }
      await postForEmail(fetchFn, url, Object.fromEntries(signed.headers), body)
    }
  }
}
