import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import CliApprove from '../src/pages/CliApprove.vue'
import { ageText, cliCodeProblem, normalizeCliCode, showCliCode } from '../src/pages/cli-code'

// The page `gw login` points at: the person types the code, sees when the request was made,
// and approves once. A code in the address is ignored.

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

async function open(path: string, answers: (() => Response)[]) {
  const calls: { url: string; method: string; csrf: string | null }[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? 'GET', csrf: new Headers(init?.headers).get('x-gw-csrf') })
    const next = answers.shift()
    if (!next) throw new Error(`unexpected request ${url}`)
    return next()
  }))
  const router = createRouter({ history: createMemoryHistory('/admin/'), routes: [{ path: '/cli', component: CliApprove }] })
  await router.push(path)
  const w = mount(CliApprove, { global: { plugins: [router], stubs: { GwShell: { template: '<div><slot /></div>' } } }, attachTo: document.body })
  await flushPromises()
  return { w, calls }
}

async function typeAndCheck(w: Awaited<ReturnType<typeof open>>['w'], text: string) {
  await w.get('#cli-code').setValue(text)
  await w.get('form').trigger('submit')
  await flushPromises()
}

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = '' })

describe('the typed code', () => {
  it('accepts spaces, dashes and small letters', () => {
    expect(normalizeCliCode(' n2eb-ukbf ')).toBe('N2EBUKBF')
    expect(normalizeCliCode('n2eb ukbf')).toBe('N2EBUKBF')
    expect(showCliCode('n2ebukbf')).toBe('N2EB-UKBF')
    expect(cliCodeProblem('n2eb-ukbf')).toBeNull()
  })
  it('says plainly what is wrong before asking the gateway', () => {
    expect(cliCodeProblem('')).toBe('Type the 8-character code your terminal shows.')
    expect(cliCodeProblem('N2EB-UKB')).toBe('The code has 8 characters. You typed 7.')
    expect(cliCodeProblem('N2EB_UKBF')).toBe('The code has only letters and digits.')
  })
  it('says how long ago the request was made', () => {
    expect(ageText(2000)).toBe('just now')
    expect(ageText(40_000)).toBe('40 seconds ago')
    expect(ageText(65_000)).toBe('1 minute ago')
    expect(ageText(185_000)).toBe('3 minutes ago')
  })
})

describe('approve a terminal sign-in', () => {
  it('ignores a code in the address and asks for one', async () => {
    const { w, calls } = await open('/cli?code=N2EBUKBF', [])
    expect(calls).toHaveLength(0)
    expect((w.get('#cli-code').element as HTMLInputElement).value).toBe('')
    expect(w.text()).not.toContain('N2EB')
  })

  it('checks a typed code, shows its age and the warning, then approves once', async () => {
    const { w, calls } = await open('/cli', [
      () => json({ userCode: 'N2EBUKBF', createdAt: 1_000, state: 'pending', ageMs: 40_000 }),
      () => json({ ok: true }),
    ])
    await typeAndCheck(w, 'n2eb ukbf')
    expect(w.find('.code').text()).toBe('N2EB-UKBF')
    expect(w.text()).toContain('Started 40 seconds ago.')
    expect(w.text()).toContain('Approve only if you started gw login in your own terminal just now.')
    expect(w.text()).toContain('for 12 hours')
    await w.get('.actions .btn').trigger('click')
    await flushPromises()
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'GET /admin/api/cli/login/N2EBUKBF',
      'POST /admin/api/cli/login/N2EBUKBF/approve',
    ])
    expect(calls[1]!.csrf).toBe('1')
    expect(w.text()).toContain('Approved.')
    expect(w.text()).toContain('You can close this tab.')
    expect(w.findAll('button')).toHaveLength(0)
  })

  it('Cancel goes back to an empty field and approves nothing', async () => {
    const { w, calls } = await open('/cli', [() => json({ userCode: 'N2EBUKBF', createdAt: 1_000, state: 'pending', ageMs: 3_000 })])
    await typeAndCheck(w, 'N2EB-UKBF')
    await w.get('.cancel').trigger('click')
    await flushPromises()
    expect(w.find('#cli-code').exists()).toBe(true)
    expect((w.get('#cli-code').element as HTMLInputElement).value).toBe('')
    expect(calls).toHaveLength(1)
  })

  it('a short code is refused before any request', async () => {
    const { w, calls } = await open('/cli', [])
    await typeAndCheck(w, 'N2EB')
    expect(w.text()).toContain('The code has 8 characters. You typed 4.')
    expect(calls).toHaveLength(0)
  })

  it('a wrong code shows the gateway message next to the field, and the field stays', async () => {
    const { w } = await open('/cli', [() => json({ error: { code: 'not_found', message: 'No sign-in request has this code, or it has run out.', fix: '9 tries left.' } }, 404)])
    await typeAndCheck(w, 'QQQQ-QQQQ')
    expect(w.get('#cli-code-note').text()).toBe('No sign-in request has this code, or it has run out. 9 tries left.')
    expect(w.get('#cli-code').attributes('aria-invalid')).toBe('true')
  })

  it('an approved request says so, with no button', async () => {
    const { w } = await open('/cli', [() => json({ userCode: 'N2EBUKBF', createdAt: 1_000, state: 'approved' })])
    await typeAndCheck(w, 'N2EBUKBF')
    expect(w.text()).toContain('This sign-in is already approved.')
    expect(w.findAll('button')).toHaveLength(0)
  })
})
