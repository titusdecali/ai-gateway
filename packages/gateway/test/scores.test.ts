import { readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import { estimateScores, feedKeyFor, openRouterBenchmarks } from '../src/catalog/scores'
import { SourceError } from '../src/catalog/sources/types'

const KEY = 'sk-test-1234'
const fixture = readFileSync(new URL('./fixtures/benchmarks-openrouter.json', import.meta.url), 'utf8')

describe('estimateScores', () => {
  test.each([
    ['free model', 0, 0, 1, 40, 60],
    ['blended 0.175', 0.1, 0.4, 0, 50, 85],
    ['blended 0.5, edge of a band', 0.5, 0.5, 0, 60, 75],
    ['blended 2', 1, 5, 0, 72, 65],
    ['blended 6', 3, 15, 0, 82, 50],
    ['blended 30', 15, 75, 0, 90, 35],
    ['NaN price, lowest paid band', NaN, 1, 0, 50, 85],
  ])('%s', (_name, input_price, output_price, is_free, quality, speed) => {
    const r = estimateScores({ input_price, output_price, is_free })
    expect(r.quality).toBe(quality)
    expect(r.speed).toBe(speed)
  })
})

describe('feedKeyFor', () => {
  test.each([
    ['openrouter', 'openai/gpt-5', 'openai/gpt-5'],
    ['openrouter', 'vendor/small:free', 'vendor/small'],
    ['zenmux', 'openai/gpt-5', 'openai/gpt-5'],
    ['openai', 'gpt-5', 'openai/gpt-5'],
    ['google', 'gemini-3-flash', 'google/gemini-3-flash'],
  ])('%s %s', (provider, provider_model_id, expected) => {
    expect(feedKeyFor({ provider, provider_model_id })).toBe(expected)
  })
})

describe('openRouterBenchmarks.fetch', () => {
  const fake = (respond: () => Response) => {
    const calls: { url: string; headers: Record<string, string> }[] = []
    const fetchFn = (async (url: string, init: RequestInit) => {
      calls.push({ url, headers: init.headers as Record<string, string> })
      return respond()
    }) as unknown as typeof fetch
    return { fetchFn, calls }
  }

  test('reads the fixture', async () => {
    const { fetchFn, calls } = fake(() => new Response(fixture, { status: 200 }))
    const map = await openRouterBenchmarks.fetch(KEY, fetchFn)
    expect(calls).toHaveLength(1)
    expect(calls[0]!.url).toBe('https://openrouter.ai/api/v1/benchmarks?source=artificial-analysis')
    expect(calls[0]!.headers.authorization).toBe(`Bearer ${KEY}`)
    expect([...map.entries()]).toEqual([['openai/gpt-5', 71.2], ['vendor/huge', 100]])
  })

  test('HTTP 403', async () => {
    const { fetchFn } = fake(() => new Response('nope', { status: 403 }))
    const err = await openRouterBenchmarks.fetch(KEY, fetchFn).catch((e) => e)
    expect(err).toBeInstanceOf(SourceError)
    expect(err.message).toBe('HTTP 403')
  })

  test('data missing', async () => {
    const { fetchFn } = fake(() => new Response('{}', { status: 200 }))
    const err = await openRouterBenchmarks.fetch(KEY, fetchFn).catch((e) => e)
    expect(err).toBeInstanceOf(SourceError)
    expect(err.message).toBe('the answer has no benchmark list')
  })
})
