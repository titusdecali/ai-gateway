import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { hasKorean } from '../src/i18n'

// Every sentence the dashboard passes to t('…') as plain text must have Korean.
// A sentence with none shows in English on a Korean page, which is easy to miss by eye.
const SRC = join(__dirname, '..', 'src')

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return path.includes('locales') ? [] : files(path)
    return /\.(vue|ts)$/.test(name) ? [path] : []
  })
}

/** The literal first argument of each t('…') or t("…") call. Calls with a variable are not listed. */
function keys(text: string): string[] {
  const out: string[] = []
  const call = /(?<![\w.$])t\(\s*(['"])((?:\\.|(?!\1).)*)\1/g
  for (const m of text.matchAll(call)) out.push(m[2]!.replace(/\\(['"\\])/g, '$1'))
  return out
}

describe('Korean coverage', () => {
  it('has Korean for every sentence passed to t()', () => {
    const missing = new Set<string>()
    let seen = 0
    for (const path of files(SRC)) {
      for (const key of keys(readFileSync(path, 'utf8'))) {
        seen += 1
        if (!hasKorean(key)) missing.add(`${path.slice(SRC.length + 1)}: ${key}`)
      }
    }
    expect(seen).toBeGreaterThan(500)
    expect([...missing].sort()).toEqual([])
  })
})
