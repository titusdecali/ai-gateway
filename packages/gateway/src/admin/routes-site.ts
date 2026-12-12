import { z } from 'zod'
import { EMAIL_FROM_FORM, HOST_NAME, OPEN_MICROSOFT_TENANTS, type OidcSettings } from '../config'
import { EmailError } from '../email/index'
import { fail } from '../errors'
import { MIN_RETENTION_DAYS } from '../jobs'
import type { Deps } from '../pipeline'
import { getSetting, setSetting, type SiteEmailService, type SiteSso } from '../settings'
import { deleteSiteSecret, originOf, readSiteSecret, saveSiteSecret, siteSecretHints, SSO_PROVIDERS, type ServerSite, type SsoProvider } from '../site'
import type { AdminApp } from './app'
import { oidcRedirectUri } from './oidc'
import { readBody, requireRole } from './session'

// The Settings page: the dashboard address, the email service, and single sign-on. No route returns a secret,
// only its last four characters. A value set on the server wins and cannot be changed here.

const SERVICE_NAME: Record<string, string> = { resend: 'Resend', postmark: 'Postmark', cloudflare: 'Cloudflare', ses: 'Amazon SES', smtp: 'SMTP' }
const SSO_NAME: Record<SsoProvider, string> = { google: 'Google', microsoft: 'Microsoft', okta: 'Okta' }
// Keys and client secrets are a few hundred characters at most. This stops a pasted page from being stored.
const MAX_SECRET_LENGTH = 2000
const MAX_ID_LENGTH = 300

const secret = z.string().trim().max(MAX_SECRET_LENGTH)
const setOnServer = (what: string) => fail('conflict', `${what} is set on the server, so it cannot be changed here.`, 'Change it where the gateway is hosted, then restart it.')

/** Plain advice for a failed test email. The error text is only an HTTP status or "network error". */
function testEmailAdvice(service: string, e: unknown): { message: string; fix: string } {
  const text = e instanceof EmailError ? e.message : ''
  if (text === 'network error') return { message: `The gateway could not reach ${service}.`, fix: 'Try again in a minute.' }
  if (text === 'HTTP 401' || text === 'HTTP 403') {
    return { message: `${service} refused the email.`, fix: `Check that you copied the whole key. Check that the From address uses a domain you verified with ${service}.` }
  }
  if (text === 'HTTP 422' || text === 'HTTP 400') {
    return { message: `${service} did not accept the From address.`, fix: `Use a From address on a domain you verified with ${service}.` }
  }
  if (text.startsWith('Cloudflare: E_SENDER_') || text === 'Cloudflare: E_EMAIL_SENDING_NOT_READY') {
    return { message: 'Cloudflare did not send the email, because the From domain is not set up for sending.', fix: 'Set up the From domain under Email Service > Email Sending in the Cloudflare dashboard, then try again.' }
  }
  if (text === 'Cloudflare: E_RECIPIENT_NOT_ALLOWED' || text === 'Cloudflare: E_RECIPIENT_PLAN_RESTRICTED') {
    return { message: 'Cloudflare did not send the email to this address.', fix: 'Cloudflare sends only to addresses verified in your account until the domain is set up for sending and the account is on Workers Paid.' }
  }
  return { message: `${service} did not send the email (${text || 'unknown error'}).`, fix: 'Try again later.' }
}

export function siteRoutes(deps: Deps) {
  const admin = requireRole(deps, 'admin')
  // A host with no saved settings (tests, older hosts) passes everything as the server's own.
  const server = (): ServerSite => deps.site?.server ?? {
    publicUrl: deps.serverUrl ?? deps.publicUrl, email: deps.email, emailFrom: deps.emailFrom,
    oidc: Object.fromEntries(Object.keys(deps.oidc ?? {}).map((k) => [k, {}])) as OidcSettings,
  }
  /** Reads the saved values again now, so the next step on the page already uses them. */
  const reload = async () => {
    if (!deps.site) return
    deps.site.clear()
    Object.assign(deps, await deps.site.get(deps))
  }

  return (app: AdminApp) => {
    app.get('/settings', admin, async (c) => {
      const srv = server()
      const hints = await siteSecretHints(deps.db)
      const savedEmail = await getSetting(deps.db, 'site.email')
      const sso = await getSetting(deps.db, 'site.sso')
      const address = deps.publicUrl
      return c.json({
        retentionDays: await getSetting(deps.db, 'logs.retention_days'),
        minRetentionDays: MIN_RETENTION_DAYS,
        address: { value: address, fromServer: srv.publicUrl !== null },
        email: srv.email
          ? { fromServer: true, sender: srv.email.name, from: srv.emailFrom, service: null, keyLast4: null, works: srv.emailFrom !== null }
          : { fromServer: false, sender: savedEmail?.service ?? null, from: savedEmail?.from ?? null, service: savedEmail?.service ?? null, keyLast4: savedEmail ? hints.email ?? null : null, works: deps.email !== null && deps.emailFrom !== null },
        sso: SSO_PROVIDERS.map((p) => {
          const saved = sso[p]
          return {
            provider: p,
            fromServer: srv.oidc[p] !== undefined,
            on: deps.oidc !== undefined && Object.hasOwn(deps.oidc, p),
            clientId: srv.oidc[p] ? null : saved?.clientId ?? null,
            tenant: p === 'microsoft' && !srv.oidc.microsoft ? sso.microsoft?.tenant ?? null : null,
            domain: p === 'okta' && !srv.oidc.okta ? sso.okta?.domain ?? null : null,
            secretLast4: srv.oidc[p] || !saved ? null : hints[`sso.${p}`] ?? null,
            returnAddress: address ? oidcRedirectUri(address, p) : null,
          }
        }),
      })
    })

    app.put('/settings/address', admin, async (c) => {
      const body = await readBody(c, z.strictObject({ address: z.string().max(MAX_ID_LENGTH) }))
      if (server().publicUrl) throw setOnServer('The dashboard address')
      const address = originOf(body.address)
      if (!address) throw fail('invalid_input', 'That is not a web address.', 'Use the address in your browser bar, like https://gateway.example.com.')
      await setSetting(deps.db, 'site.address', address, deps.now())
      await reload()
      return c.json({ ok: true, address })
    })

    app.put('/settings/email', admin, async (c) => {
      const body = await readBody(c, z.strictObject({ service: z.enum(['resend', 'postmark']), from: z.string().trim().max(MAX_ID_LENGTH), key: secret.optional() }))
      if (server().email) throw setOnServer('The email service')
      if (!EMAIL_FROM_FORM.test(body.from)) throw fail('invalid_input', 'The From address is not an email address.', 'Use an address like alerts@example.com.')
      const saved = await getSetting(deps.db, 'site.email')
      const key = body.key ?? ''
      // The key can be left empty to keep the saved one, but only for the same service.
      if (key === '' && (saved?.service !== body.service || !(await readSiteSecret(deps.db, deps.masterKey, 'email')))) {
        throw fail('invalid_input', `Paste your ${SERVICE_NAME[body.service]} key.`, 'Open the link next to the key box to make one.')
      }
      if (key !== '') await saveSiteSecret(deps.db, deps.masterKey, 'email', key, deps.now())
      await setSetting(deps.db, 'site.email', { service: body.service, from: body.from }, deps.now())
      await reload()
      return c.json({ ok: true })
    })

    app.delete('/settings/email', admin, async (c) => {
      if (server().email) throw setOnServer('The email service')
      await setSetting(deps.db, 'site.email', null, deps.now())
      await deleteSiteSecret(deps.db, 'email')
      await reload()
      return c.json({ ok: true })
    })

    // Sends one email to the signed-in admin, so they see it arrive.
    app.post('/settings/email/test', admin, async (c) => {
      await reload()
      if (!deps.email || !deps.emailFrom) throw fail('invalid_input', 'No email service is set up yet.', 'Save an email service first.')
      const to = c.get('user').email
      const service = SERVICE_NAME[deps.email.name as SiteEmailService] ?? deps.email.name
      try {
        await deps.email.send({
          from: deps.emailFrom, to: [to], subject: '[AI Gateway] Test email',
          text: 'Email from your AI Gateway works. Alert emails and sign-in codes will arrive like this one.',
          html: '<p>Email from your AI Gateway works. Alert emails and sign-in codes will arrive like this one.</p>',
        })
      } catch (e) {
        const advice = testEmailAdvice(service, e)
        throw fail('email_failed', advice.message, advice.fix)
      }
      return c.json({ ok: true, to })
    })

    app.put('/settings/sso/:provider', admin, async (c) => {
      const p = c.req.param('provider') as SsoProvider
      if (!SSO_PROVIDERS.includes(p)) throw fail('not_found', 'No such sign-in provider.', `Use one of: ${SSO_PROVIDERS.join(', ')}.`)
      const body = await readBody(c, z.strictObject({
        clientId: z.string().trim().min(1, 'is empty').max(MAX_ID_LENGTH), secret: secret.optional(),
        tenant: z.string().trim().max(MAX_ID_LENGTH).optional(), domain: z.string().trim().max(MAX_ID_LENGTH).optional(),
      }))
      if (server().oidc[p]) throw setOnServer(`${SSO_NAME[p]} sign-in`)
      if (!deps.publicUrl) throw fail('invalid_input', 'The dashboard address is not set.', 'Set it at the top of this page first. The sign-in return address is built from it.')
      const sso: SiteSso = await getSetting(deps.db, 'site.sso')
      if ((body.secret ?? '') === '' && !(sso[p] && await readSiteSecret(deps.db, deps.masterKey, `sso.${p}`))) {
        throw fail('invalid_input', 'Paste the client secret.', `Copy it from ${SSO_NAME[p]} when you make the client.`)
      }
      if (p === 'google') sso.google = { clientId: body.clientId }
      if (p === 'microsoft') {
        const tenant = (body.tenant ?? '').trim()
        if (!HOST_NAME.test(tenant) || OPEN_MICROSOFT_TENANTS.includes(tenant.toLowerCase())) {
          throw fail('invalid_input', 'The tenant ID is not right.', 'Copy "Directory (tenant) ID" from the app\'s Overview page in Microsoft Entra.')
        }
        sso.microsoft = { tenant, clientId: body.clientId }
      }
      if (p === 'okta') {
        const domain = (body.domain ?? '').trim().replace(/^https:\/\//, '').replace(/\/+$/, '')
        if (!HOST_NAME.test(domain)) throw fail('invalid_input', 'The Okta domain is not right.', 'Use the domain only, like dev-123456.okta.com.')
        sso.okta = { domain, clientId: body.clientId }
      }
      if (body.secret) await saveSiteSecret(deps.db, deps.masterKey, `sso.${p}`, body.secret, deps.now())
      await setSetting(deps.db, 'site.sso', sso, deps.now())
      await reload()
      return c.json({ ok: true })
    })

    app.delete('/settings/sso/:provider', admin, async (c) => {
      const p = c.req.param('provider') as SsoProvider
      if (!SSO_PROVIDERS.includes(p)) throw fail('not_found', 'No such sign-in provider.', `Use one of: ${SSO_PROVIDERS.join(', ')}.`)
      if (server().oidc[p]) throw setOnServer(`${SSO_NAME[p]} sign-in`)
      const sso = await getSetting(deps.db, 'site.sso')
      delete sso[p]
      await setSetting(deps.db, 'site.sso', sso, deps.now())
      await deleteSiteSecret(deps.db, `sso.${p}`)
      await reload()
      return c.json({ ok: true })
    })
  }
}
