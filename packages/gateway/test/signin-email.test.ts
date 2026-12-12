import { afterEach, expect, test, vi } from 'vitest'
import { sendSigninCode, useSigninCode } from '../src/admin/signin'
import { EmailError } from '../src/email/index'
import { addUser } from './admin-helpers'
import { makeDeps, seed } from './helpers'

afterEach(() => { vi.restoreAllMocks() })

const captureLogs = () => {
  const lines: string[] = []
  for (const m of ['log', 'error'] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => { lines.push(a.map(String).join(' ')) })
  return lines
}

test('a failed sign-in email puts the code in the log, and that code signs in', async () => {
  const { deps, settle } = await makeDeps()
  await seed(deps)
  await addUser(deps, 'bea', 'engineer')
  deps.emailFrom = 'gateway@example.com'
  deps.email = { name: 'cloudflare', send: async () => { throw new EmailError('Cloudflare: E_RECIPIENT_NOT_ALLOWED') } }
  const lines = captureLogs()
  await sendSigninCode(deps, 'bea@example.com')
  await settle()
  const line = lines.find((l) => l.startsWith('AI Gateway sign-in code for bea@example.com:'))
  expect(line).toContain('the email failed: Cloudflare: E_RECIPIENT_NOT_ALLOWED')
  const code = /: ([A-Z0-9]{4}-[A-Z0-9]{4})/.exec(line!)![1]!
  expect(await useSigninCode(deps, 'bea@example.com', code)).toBe('bea')
})

test('the sender is read once, so removing the email service mid-send still logs the send', async () => {
  const { deps, settle } = await makeDeps()
  await seed(deps)
  await addUser(deps, 'bea', 'engineer')
  deps.emailFrom = 'gateway@example.com'
  let finish!: () => void
  deps.email = { name: 'resend', send: () => new Promise<void>((ok) => { finish = ok }) }
  const lines = captureLogs()
  await sendSigninCode(deps, 'bea@example.com')
  deps.email = null
  finish()
  await settle()
  expect(lines.at(-1)).toBe('AI Gateway sign-in code: emailed to bea@example.com through resend.')
})
