import { readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import { SOURCES } from '../src/catalog/sources'
import { openRouterPublicPrices } from '../src/catalog/sources/openrouter'
import { SourceError } from '../src/catalog/sources/types'

const fx = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')
const KEY = 'sk-test-1234'

interface Call { url: string; headers: Record<string, string> }
/** Fake fetch: answers by URL through `respond`, and records every call. */
function fake(respond: (url: string) => Response) {
  const calls: Call[] = []
  const fetchFn = (async (url: string, init: RequestInit) => {
    calls.push({ url, headers: init.headers as Record<string, string> })
    return respond(url)
  }) as unknown as typeof fetch
  return { fetchFn, calls }
}
const json = (name: string) => new Response(fx(name), { status: 200 })
const noPrice = { inputPrice: null, outputPrice: null, cachedInputPrice: null }

// One answer per source, used by the shared failure cases.
const GOOD: Record<string, (url: string) => Response> = {
  openrouter: () => json('models-openrouter.json'),
  zenmux: () => json('models-zenmux.json'),
  openai: () => json('models-openai.json'),
  anthropic: () => json('models-anthropic-2.json'),
  google: () => json('models-google-2.json'),
}

describe('openrouter', () => {
  test('lists priced models per million tokens', async () => {
    const { fetchFn, calls } = fake(() => json('models-openrouter.json'))
    const models = await SOURCES.openrouter!.list(KEY, fetchFn)
    expect(calls[0]!.url).toBe('https://openrouter.ai/api/v1/models')
    expect(calls[0]!.headers.authorization).toBe(`Bearer ${KEY}`)
    expect(models).toHaveLength(3)
    expect(models[0]).toEqual({ providerModelId: 'anthropic/claude-haiku-5.5', contextWindow: 200000, inputPrice: 1, outputPrice: 5, cachedInputPrice: 0.1, modalities: ['text', 'image'] })
    expect(models[1]).toMatchObject({ providerModelId: 'vendor/small:free', inputPrice: 0, outputPrice: 0, cachedInputPrice: null })
    expect(models[2]!.providerModelId).toBe('vendor/tiny')
    expect(models[2]!.inputPrice).toBe(0.28)
    expect(models[2]!.outputPrice).toBe(1.1)
    const ids = models.map((m) => m.providerModelId)
    expect(ids).not.toContain('openrouter/auto')
    expect(ids).not.toContain('vendor/odd')
  })

  test('data is not an array', async () => {
    const { fetchFn } = fake(() => new Response('{"data":"x"}', { status: 200 }))
    await expect(SOURCES.openrouter!.list(KEY, fetchFn)).rejects.toMatchObject({ name: 'SourceError', message: 'the answer has no model list' })
  })
})

test('openRouterPublicPrices sends no authorization header', async () => {
  const { fetchFn, calls } = fake(() => json('models-openrouter.json'))
  const map = await openRouterPublicPrices(fetchFn)
  expect(calls[0]!.url).toBe('https://openrouter.ai/api/v1/models')
  expect(Object.keys(calls[0]!.headers).map((k) => k.toLowerCase())).not.toContain('authorization')
  expect(map.get('anthropic/claude-haiku-5.5')).toEqual({ inputPrice: 1, outputPrice: 5, cachedInputPrice: 0.1 })
  expect(map.has('openrouter/auto')).toBe(false)
})

test('zenmux takes the tier that starts at 0 tokens', async () => {
  const { fetchFn, calls } = fake(() => json('models-zenmux.json'))
  const models = await SOURCES.zenmux!.list(KEY, fetchFn)
  expect(calls[0]!.url).toBe('https://zenmux.ai/api/v1/models')
  expect(calls[0]!.headers.authorization).toBe(`Bearer ${KEY}`)
  const by = Object.fromEntries(models.map((m) => [m.providerModelId, m]))
  expect(by['anthropic/claude-sonnet-4.5']).toMatchObject({ inputPrice: 3, outputPrice: 15, cachedInputPrice: 0.3 })
  expect(by['vendor/free-one']).toMatchObject({ inputPrice: 0, outputPrice: 0 })
  expect(by['vendor/per-second']).toMatchObject({ inputPrice: null, outputPrice: null })
})

test('openai lists ids with no prices', async () => {
  const { fetchFn, calls } = fake(() => json('models-openai.json'))
  const models = await SOURCES.openai!.list(KEY, fetchFn)
  expect(calls[0]!.url).toBe('https://api.openai.com/v1/models')
  expect(calls[0]!.headers.authorization).toBe(`Bearer ${KEY}`)
  expect(models).toEqual([
    { providerModelId: 'gpt-5', contextWindow: null, ...noPrice, modalities: ['text'] },
    { providerModelId: 'text-embedding-3-small', contextWindow: null, ...noPrice, modalities: ['text'] },
  ])
})

describe('anthropic', () => {
  test('follows pages and sends the version header', async () => {
    const { fetchFn, calls } = fake((url) => json(url.includes('after_id') ? 'models-anthropic-2.json' : 'models-anthropic-1.json'))
    const models = await SOURCES.anthropic!.list(KEY, fetchFn)
    expect(calls.map((c) => c.url)).toEqual([
      'https://api.anthropic.com/v1/models?limit=1000',
      'https://api.anthropic.com/v1/models?limit=1000&after_id=claude-opus-5-5',
    ])
    expect(calls[0]!.headers['x-api-key']).toBe(KEY)
    expect(calls[0]!.headers['anthropic-version']).toBe('2026-10-21')
    expect(models).toEqual([
      { providerModelId: 'claude-opus-5-5', contextWindow: 500000, ...noPrice, modalities: ['text'] },
      { providerModelId: 'claude-haiku-5-5', contextWindow: null, ...noPrice, modalities: ['text'] },
    ])
  })

  test('stops after 20 pages', async () => {
    const { fetchFn, calls } = fake(() => json('models-anthropic-1.json'))
    await expect(SOURCES.anthropic!.list(KEY, fetchFn)).rejects.toMatchObject({ name: 'SourceError', message: 'more than 20 pages' })
    expect(calls).toHaveLength(20)
  })
})

test('google follows pages, keeps the key out of the URL, drops embedding models', async () => {
  const { fetchFn, calls } = fake((url) => json(url.includes('pageToken') ? 'models-google-2.json' : 'models-google-1.json'))
  const models = await SOURCES.google!.list(KEY, fetchFn)
  expect(calls.map((c) => c.url)).toEqual([
    'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000',
    'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000&pageToken=p2',
  ])
  for (const c of calls) {
    expect(c.headers['x-goog-api-key']).toBe(KEY)
    expect(c.url).not.toContain(KEY)
  }
  expect(models.map((m) => m.providerModelId)).toEqual(['gemini-3-flash', 'gemini-3-pro'])
  expect(models[0]!.contextWindow).toBe(1000000)
})

describe.each(Object.entries(SOURCES))('%s failures', (name, source) => {
  test('HTTP 401 keeps the body out of the message', async () => {
    const { fetchFn } = fake(() => new Response('bad key sk-test-1234', { status: 401 }))
    const err = await source.list(KEY, fetchFn).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(SourceError)
    expect((err as SourceError).message).toBe('HTTP 401')
    expect((err as SourceError).message).not.toContain('sk-test')
  })

  test('body is not JSON', async () => {
    const { fetchFn } = fake(() => new Response('<html>', { status: 200 }))
    await expect(source.list(KEY, fetchFn)).rejects.toMatchObject({ name: 'SourceError', message: 'the answer was not JSON' })
  })

  test('fetch rejects', async () => {
    const fetchFn = (async () => { throw new TypeError(`connect failed ${KEY}`) }) as unknown as typeof fetch
    const err = await source.list(KEY, fetchFn).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(SourceError)
    expect((err as SourceError).message.startsWith('network error')).toBe(true)
    expect((err as SourceError).message).not.toContain(KEY)
  })

  test('good answer parses', async () => {
    const { fetchFn } = fake(GOOD[name]!)
    expect((await source.list(KEY, fetchFn)).length).toBeGreaterThan(0)
  })
})
