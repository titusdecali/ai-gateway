import { mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { configDirFor, loadConfig, saveConfig } from '../src/config.ts'
import { makeEnv } from './helpers.ts'

describe('config', () => {
  it('saves with file mode 0600 and folder mode 0700, and loads it back', () => {
    const { env } = makeEnv()
    const cfg = { url: 'https://gw.test', session: 'gws_x', expiresAt: 5, user: { email: 'a@b.c' } }
    saveConfig(env.configDir, cfg)
    expect(loadConfig(env.configDir)).toEqual(cfg)
    expect(statSync(join(env.configDir, 'session.json')).mode & 0o777).toBe(0o600)
    expect(statSync(env.configDir).mode & 0o777).toBe(0o700)
  })

  it('tightens a file that was saved with looser rights', () => {
    const { env } = makeEnv()
    mkdirSync(env.configDir, { recursive: true })
    writeFileSync(join(env.configDir, 'session.json'), '{}', { mode: 0o644 })
    saveConfig(env.configDir, { url: 'u', session: 's', expiresAt: 1, user: null })
    expect(statSync(join(env.configDir, 'session.json')).mode & 0o777).toBe(0o600)
  })

  it('replaces session.json atomically via temp file, no .tmp left behind', () => {
    const { env } = makeEnv()
    mkdirSync(env.configDir, { recursive: true })
    writeFileSync(join(env.configDir, 'session.json'), '{}', { mode: 0o644 })
    saveConfig(env.configDir, { url: 'u', session: 's', expiresAt: 1, user: null })
    if (process.platform !== 'win32') expect(statSync(join(env.configDir, 'session.json')).mode & 0o777).toBe(0o600)
    expect(readdirSync(env.configDir).filter((f) => f.endsWith('.tmp'))).toHaveLength(0)
  })

  it('returns null when there is no file or it is not valid', () => {
    const { env } = makeEnv()
    expect(loadConfig(env.configDir)).toBeNull()
    mkdirSync(env.configDir, { recursive: true })
    writeFileSync(join(env.configDir, 'session.json'), 'not json')
    expect(loadConfig(env.configDir)).toBeNull()
  })

  it('picks the config folder by platform', () => {
    expect(configDirFor({ XDG_CONFIG_HOME: '/x' }, 'linux', '/home/u')).toBe('/x/ai-gateway')
    expect(configDirFor({}, 'darwin', '/home/u')).toBe('/home/u/.config/ai-gateway')
    expect(configDirFor({ APPDATA: 'C:\\Users\\u\\AppData\\Roaming' }, 'win32', 'C:\\Users\\u')).toContain('ai-gateway')
    expect(configDirFor({ APPDATA: 'C:\\Users\\u\\AppData\\Roaming' }, 'win32', 'C:\\Users\\u')).toContain('AppData')
  })
})
