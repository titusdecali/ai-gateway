// Takes screenshots of every dashboard screen, for design review and the README.
// Part 1 walks the first-run setup on an empty gateway, as a new owner would.
// Part 2 opens every page of a gateway that has 60 days of sample calls.
// Both use a local SQLite database and the dev fake provider. Nothing here touches a real provider.
//
//   pnpm --filter @ai-gateway/dashboard build
//   node scripts/screens.mjs [out-dir] [--only=setup|pages] [--light]      (default out-dir: ./screens)
//   Dark is the dashboard's default theme. --light takes the same screens in the light theme.

import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { webcrypto } from 'node:crypto'
import { chromium } from 'playwright'

const ROOT = resolve(import.meta.dirname, '..')
const GATEWAY = join(ROOT, 'packages/gateway')
const args = process.argv.slice(2)
const OUT = resolve(args.find((a) => !a.startsWith('--')) ?? join(ROOT, 'screens'))
const ONLY = args.find((a) => a.startsWith('--only='))?.slice(7) ?? 'all'
// 8787 is the default and is often taken on a dev machine. The fake provider gets its own port too,
// passed to both processes, because its default 8799 is also used by other local servers.
const PORT = 8794
const FAKE_PORT = '8793'
const BASE = `http://localhost:${PORT}`
const DESKTOP = { width: 1440, height: 900 }
const PHONE = { width: 390, height: 844 }
const THEME = args.includes('--light') ? 'light' : 'dark'
const OWNER = { name: 'Mira Okafor', email: 'mira@example.com', password: 'kettle-window-harbor-42' }

const children = []
function start(args, env) {
  const child = spawn('pnpm', ['exec', 'tsx', ...args], { cwd: GATEWAY, env: { ...process.env, GW_FAKE_PROVIDER_PORT: FAKE_PORT, ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
  const out = { text: '' }
  child.stdout.on('data', (d) => { out.text += d })
  child.stderr.on('data', (d) => { out.text += d })
  children.push(child)
  return { child, out }
}
const run = (args, env) => new Promise((ok, fail) => {
  const { child, out } = start(args, env)
  child.on('exit', (code) => (code === 0 ? ok(out.text) : fail(new Error(out.text))))
})
async function waitFor(url, tries = 80) {
  for (let i = 0; i < tries; i++) {
    try { if ((await fetch(url)).ok) return } catch {}
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error(`Nothing answered at ${url}`)
}
const stop = (p) => new Promise((ok) => { p.child.on('exit', ok); p.child.kill() })
process.on('exit', () => { for (const c of children) c.kill() })

const masterKey = Buffer.from(webcrypto.getRandomValues(new Uint8Array(32))).toString('base64')
const tmp = mkdtempSync(join(tmpdir(), 'gw-screens-'))
mkdirSync(OUT, { recursive: true })
const shots = []

await run(['-e', '0'], {}).catch(() => {})
start(['scripts/fake-provider.ts'], {})
await waitFor(`http://localhost:${FAKE_PORT}/v1/models`)
const browser = await chromium.launch()

/** Full-page screenshots at desktop and phone width, in the theme picked by --light. */
async function shoot(page, name, { phone = true } = {}) {
  await page.waitForLoadState('networkidle')
  await page.waitForTimeout(400)
  await page.screenshot({ path: join(OUT, `${name}-desktop.png`), fullPage: true })
  shots.push(`${name}-desktop.png`)
  if (phone) {
    await page.setViewportSize(PHONE)
    await page.waitForTimeout(300)
    await page.screenshot({ path: join(OUT, `${name}-phone.png`), fullPage: true })
    shots.push(`${name}-phone.png`)
    await page.setViewportSize(DESKTOP)
  }
}
async function gateway(db) {
  const env = { GW_DEV_FAKE_PROVIDER: '1', DATABASE_URL: `sqlite:${join(tmp, db)}`, GW_MASTER_KEY: masterKey, PORT: String(PORT) }
  const gw = start(['src/server.ts'], env)
  await waitFor(`${BASE}/healthz`).catch((e) => { console.error(gw.out.text); throw e })
  return { gw, env }
}

// ---- Part 1: first-run setup, as a new owner sees it.
if (ONLY === 'all' || ONLY === 'setup') {
  const { gw } = await gateway('setup.db')
  const ctx = await browser.newContext({ viewport: DESKTOP, colorScheme: THEME })
  await ctx.addInitScript((t) => { localStorage.setItem('gw-theme', t) }, THEME)
  const page = await ctx.newPage()
  await page.goto(`${BASE}/`)
  await shoot(page, 'setup-1-claim')
  await page.getByLabel('Your name').fill(OWNER.name)
  await page.getByLabel('Your email').fill(OWNER.email)
  await page.getByRole('button', { name: 'Suggest a strong password' }).click()
  await shoot(page, 'setup-1-claim-suggested')
  await page.getByLabel('Password').fill(OWNER.password)
  await page.getByRole('button', { name: 'Create account' }).click()
  await page.waitForTimeout(1000)
  await shoot(page, 'setup-2-key')
  await page.getByRole('combobox').first().click()
  await page.getByRole('option', { name: /Fake provider/ }).click()
  await page.getByLabel(/^Fake provider.* key$/).fill('fake-key-0000')
  await shoot(page, 'setup-2-key-filled')
  await page.getByRole('button', { name: /Save key/ }).click()
  await page.waitForTimeout(2500)
  await shoot(page, 'setup-3-models')
  await page.locator('label.choice', { hasText: 'Choose models' }).click()
  await page.waitForTimeout(800)
  await shoot(page, 'setup-3-models-choose')
  await page.locator('label.choice', { hasText: 'Allow all models' }).click()
  await page.waitForTimeout(1500)
  await shoot(page, 'setup-4-app')
  // One button makes the app and its key and sends the test message.
  await page.getByRole('button', { name: /Create app/ }).click()
  await page.waitForTimeout(3500)
  await shoot(page, 'setup-4-app-key')
  await shoot(page, 'setup-5-done')
  await page.getByText('Example code for your developer').click()
  await page.waitForTimeout(300)
  await shoot(page, 'setup-5-done-code', { phone: false })
  // Sign out, then the sign-in page.
  await ctx.clearCookies()
  await page.goto(`${BASE}/admin/signin`)
  await shoot(page, 'signin')
  await ctx.close()
  await stop(gw)
}

// ---- Part 2: every page, with 60 days of sample calls.
if (ONLY === 'all' || ONLY === 'pages') {
  const env = { GW_DEV_FAKE_PROVIDER: '1', DATABASE_URL: `sqlite:${join(tmp, 'demo.db')}`, GW_MASTER_KEY: masterKey }
  await run(['scripts/dev-seed.ts', '--demo'], env)
  const { gw } = await gateway('demo.db')
  const ctx = await browser.newContext({ viewport: DESKTOP, colorScheme: THEME })
  await ctx.addInitScript((t) => { localStorage.setItem('gw-theme', t) }, THEME)
  const page = await ctx.newPage()
  // Sign in with an email code. Email is not set up here, so the gateway prints the code to its log.
  await page.goto(`${BASE}/admin/signin`)
  await page.getByRole('button', { name: /Sign in with an email code/ }).click()
  await page.getByLabel('Email').fill('dev@example.com')
  await page.getByRole('button', { name: 'Send code' }).click()
  await page.waitForTimeout(800)
  const code = gw.out.text.match(/sign-in code for dev@example\.com: ([A-Z0-9-]+)/)?.[1]
  if (!code) throw new Error(`No sign-in code in the log:\n${gw.out.text}`)
  await page.getByLabel('Sign-in code').fill(code)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForTimeout(1500)

  const pages = [
    ['overview', '/admin/overview'], ['logs', '/admin/logs'],
    ['models-tiers', '/admin/models?tab=tiers'], ['models-catalog', '/admin/models?tab=catalog'],
    ['models-keys', '/admin/models?tab=keys'], ['access-tokens', '/admin/access?tab=tokens'],
    ['access-namespaces', '/admin/access?tab=namespaces'], ['access-people', '/admin/access?tab=people'],
    ['alerts', '/admin/alerts'], ['rules', '/admin/rules'], ['settings', '/admin/settings'],
  ]
  for (const [name, path] of pages) {
    await page.goto(`${BASE}${path}`)
    await shoot(page, `page-${name}`)
  }
  // The New access key panel: the key map, an app or feature, and a new app made in place.
  await page.goto(`${BASE}/admin/access?tab=tokens`)
  await page.waitForLoadState('networkidle')
  await page.getByRole('button', { name: 'New access key' }).first().click()
  await page.getByRole('button', { name: 'An app or feature' }).click()
  await page.getByLabel('Name', { exact: true }).fill('support-chat')
  await page.getByRole('button', { name: '+ New app' }).click()
  await page.getByLabel('Short name for the new app').fill('support.voice')
  await page.getByRole('button', { name: 'Add app' }).click()
  await page.waitForTimeout(600)
  await shoot(page, 'page-access-new-key')
  // Settings: the email form filled in, and the Google sign-in steps open. Nothing is saved: that would call Resend.
  await page.goto(`${BASE}/admin/settings`)
  await page.waitForLoadState('networkidle')
  await page.getByLabel('Key', { exact: true }).fill('re_example_key_0000')
  await page.getByLabel('From address').fill('alerts@example.com')
  await page.getByRole('button', { name: 'Set up' }).first().click()
  await page.waitForTimeout(300)
  await shoot(page, 'page-settings-forms')
  // One log row opened.
  await page.goto(`${BASE}/admin/logs`)
  await page.waitForLoadState('networkidle')
  await page.locator('table tbody tr').first().click().catch(() => {})
  await page.waitForTimeout(800)
  await shoot(page, 'page-logs-detail', { phone: false })
  // The Ask drawer over the Overview, with an answer and its chart. Ask stays off, so the admin turns
  // it on with the question. Its model is the fake one (the demo's other provider keys are not real),
  // which answers with a plan, then a bar chart of the spend by app.
  await page.goto(`${BASE}/admin/overview`)
  await page.waitForLoadState('networkidle')
  await page.evaluate(() => fetch('/admin/api/insights', { method: 'PUT', headers: { 'content-type': 'application/json', 'x-gw-csrf': '1' }, body: JSON.stringify({ enabled: false, model: 'fake/echo' }) }))
  await page.keyboard.press('/')
  await page.getByRole('button', { name: 'What did we spend this week, by app?' }).click()
  await page.getByRole('button', { name: 'Turn on and ask' }).click()
  await page.locator('.ask-drawer figure').waitFor({ timeout: 15000 })
  await shoot(page, 'page-ask')
  // "Generate report" on the Overview writes its report into the same drawer, as the first answer.
  await page.getByRole('button', { name: 'New chat' }).click()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Generate report' }).click()
  await page.locator('.ask-drawer .turns .heading').first().waitFor({ timeout: 15000 })
  await shoot(page, 'page-ask-report')
  await ctx.close()
  await stop(gw)
}

await browser.close()
rmSync(tmp, { recursive: true, force: true })
console.log(`${shots.length} screenshots in ${OUT}`)
process.exit(0)
