import { describe, expect, test } from 'vitest'
import { DEFAULT_PORT, FAKE_PROVIDER_PORT, readConfig } from '../src/config'

const good = { DATABASE_URL: 'sqlite:./gateway.db', GW_MASTER_KEY: 'abc', PORT: '9000' }
const message = (env: Record<string, string | undefined>) => {
  const r = readConfig(env)
  return r.ok ? null : r.message
}

describe('readConfig', () => {
  test('good values', () => {
    expect(readConfig(good)).toMatchObject({ ok: true, databaseUrl: 'sqlite:./gateway.db', masterKey: 'abc', port: 9000 })
  })
  test('PORT defaults when unset', () => {
    expect(readConfig({ ...good, PORT: undefined })).toMatchObject({ ok: true, port: DEFAULT_PORT })
  })
  test.each(['postgres://u:p@h/db', 'postgresql://u:p@h/db', 'sqlite::memory:'])('accepts %s', (url) => {
    expect(readConfig({ ...good, DATABASE_URL: url }).ok).toBe(true)
  })
  test('missing DATABASE_URL and GW_MASTER_KEY name the variable', () => {
    expect(message({ ...good, DATABASE_URL: undefined })).toContain('DATABASE_URL')
    expect(message({ ...good, DATABASE_URL: '' })).toContain('DATABASE_URL')
    expect(message({ ...good, GW_MASTER_KEY: undefined })).toContain('GW_MASTER_KEY')
    expect(message({})).toContain('DATABASE_URL')
  })
  test('an unknown scheme names the three accepted forms and never prints the URL', () => {
    const m = message({ ...good, DATABASE_URL: 'mysql://user:hunter2@host/db' })!
    expect(m).toContain('postgres://')
    expect(m).toContain('postgresql://')
    expect(m).toContain('sqlite:')
    expect(m).not.toContain('hunter2')
    expect(m).not.toContain('mysql')
  })
  test.each(['abc', '0', '65536', '-1', '80.5', '', ' 80', '1e3'])('bad PORT %j', (port) => {
    expect(message({ ...good, PORT: port })).toContain('PORT')
  })
  test.each(['1', '65535'])('edge PORT %s is accepted', (port) => {
    expect(readConfig({ ...good, PORT: port })).toMatchObject({ ok: true, port: Number(port) })
  })
  test('the fake provider port is 8799', () => { expect(FAKE_PROVIDER_PORT).toBe(8799) })
})
