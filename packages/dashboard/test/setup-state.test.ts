import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CatalogModel, GatewayState, GatewayToken, LogRow, Namespace, ProviderKey } from '../src/api'
import { loadSetupInput, setupProgress, type SetupInput } from '../src/setup-state'

const fresh: GatewayState = { needsSetup: true, setupNeedsCode: true, signedIn: false, signIn: { email: true, emailDelivery: false, password: false, oidc: [] } }
const admin: GatewayState = {
  needsSetup: false, setupNeedsCode: false, signedIn: true, user: { id: 'u1', email: 'mira@example.com', name: 'Mira Okafor', role: 'admin' },
  signIn: { email: true, emailDelivery: false, password: false, oidc: [] },
}
const key = (over: Partial<ProviderKey> = {}): ProviderKey => ({ id: 'k1', provider: 'openrouter', label: 'main', last4: '4f2a', status: 'active', drain_until: null, created_at: 1, ...over })
const model = (id: string, status: string): CatalogModel => ({
  id, provider: 'openrouter', providerModelId: id, status, contextWindow: 8000, inputPrice: 1, outputPrice: 2, cachedInputPrice: null,
  isFree: false, quality: 50, speed: 50, firstSeen: 1, blockedByCap: false,
})
const ns = (name: string): Namespace => ({ name, created_at: 1, log_text: false, text_retention_days: null, calls: 0, spend_usd: 0 })
const call = { id: 'l1', namespace: 'support.chat', model: 'openrouter/small', status: 'ok' } as LogRow

const input = (over: Partial<SetupInput>): SetupInput => ({ state: admin, keys: [], models: [], namespaces: [], tokens: [], answeredCalls: [], ...over })
const statuses = (i: SetupInput) => setupProgress(i).steps.map((s) => s.status)

describe('setupProgress', () => {
  it('starts at the claim step on a fresh gateway, with every other step locked', () => {
    const p = setupProgress(input({ state: fresh }))
    expect(p.current).toBe('claim')
    expect(p.done).toBe(0)
    expect(statuses(input({ state: fresh }))).toEqual(['current', 'locked', 'locked', 'locked'])
  })

  it('asks for a key once the gateway is claimed, and names the person', () => {
    const p = setupProgress(input({}))
    expect(p.current).toBe('key')
    expect(p.steps[0]!.summary).toBe('Signed in as Mira Okafor (mira@example.com).')
  })

  it('does not count a retired key', () => {
    expect(setupProgress(input({ keys: [key({ status: 'retired' })] })).current).toBe('key')
    expect(setupProgress(input({ keys: [key({ status: 'draining' })] })).current).toBe('models')
  })

  it('shows only the label and the last 4 of a saved key', () => {
    const p = setupProgress(input({ keys: [key()] }))
    expect(p.steps[1]!.summary).toBe('OpenRouter key "main", ending in 4f2a.')
    expect(setupProgress(input({ keys: [key({ last4: '' })] })).steps[1]!.summary).toBe('OpenRouter key "main".')
  })

  it('needs an approved model: pending ones do not count', () => {
    const pendingOnly = input({ keys: [key()], models: [model('openrouter/a', 'pending')] })
    expect(setupProgress(pendingOnly).current).toBe('models')
    const approved = input({ keys: [key()], models: [model('openrouter/a', 'active'), model('openrouter/b', 'pending'), model('openrouter/c', 'retired')] })
    const p = setupProgress(approved)
    expect(p.current).toBe('app')
    expect(p.steps[2]!.summary).toBe('1 of 2 models allowed.')
  })

  it('ends with the app step, done once the app exists and a call was answered', () => {
    const almost = input({ keys: [key()], models: [model('openrouter/a', 'active')], namespaces: [ns('support.chat')], tokens: [{ id: 't1' } as GatewayToken] })
    expect(setupProgress(almost).current).toBe('app')
    const done = setupProgress({ ...almost, answeredCalls: [call] })
    expect(done.current).toBeNull()
    expect(done.done).toBe(4)
    expect(done.steps[3]!.summary).toBe('support.chat is connected. Its test message was answered by openrouter/small.')
  })

  it('shows a later step as done when its state exists, even before an earlier one', () => {
    expect(statuses(input({ namespaces: [ns('support.chat')], answeredCalls: [call] }))).toEqual(['done', 'current', 'locked', 'done'])
  })
})

describe('loadSetupInput', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('reads nothing but the state before the first admin exists', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const out = await loadSetupInput(fresh)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(setupProgress(out).current).toBe('claim')
  })

  it('reads keys, models, namespaces, tokens and answered calls, and works out the next step', async () => {
    const answers: Record<string, unknown> = {
      '/admin/api/keys': { items: [key()], nextCursor: null },
      '/admin/api/models': { models: [model('openrouter/a', 'active')] },
      '/admin/api/namespaces': { items: [], nextCursor: null },
      '/admin/api/tokens': { items: [], nextCursor: null },
      '/admin/api/logs': { rows: [], nextCursor: null },
    }
    const fetchMock = vi.fn(async (url: string) => new Response(JSON.stringify(answers[url.split('?')[0]!]), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const out = await loadSetupInput(admin, Date.UTC(2026, 10, 18))
    expect(setupProgress(out).current).toBe('app')
    const logUrl = fetchMock.mock.calls.map((c) => c[0]).find((u) => u.startsWith('/admin/api/logs'))!
    expect(logUrl).toContain('status=ok')
    expect(logUrl).toContain('limit=1')
  })

  it('skips the lists for a person who is not an admin', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    await loadSetupInput({ ...admin, user: { ...admin.user!, role: 'engineer' } })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
