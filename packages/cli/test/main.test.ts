import { describe, expect, it } from 'vitest'
import { run } from '../src/main.ts'
import { makeEnv } from './helpers.ts'

const COMMANDS = [[], ['login'], ['logout'], ['whoami'], ['token'], ['models'], ['tiers'], ['usage'], ['usage', 'import']]

describe('arguments', () => {
  it.each(COMMANDS)('prints help for gw %s --help and exits 0', async (...cmd) => {
    const t = makeEnv()
    const code = await run([...cmd, '--help'], t.env)
    expect(code).toBe(0)
    expect(t.out()).toContain('gw')
    expect(t.out()).not.toMatch(/gws_[A-Za-z0-9]/)
    expect(t.calls).toEqual([])
  })

  it('exits 2 for an unknown command', async () => {
    const t = makeEnv()
    expect(await run(['nope'], t.env)).toBe(2)
    expect(t.err()).toContain('nope')
  })

  it('exits 2 for an unknown option, and names the help', async () => {
    const t = makeEnv()
    expect(await run(['whoami', '--bogus'], t.env)).toBe(2)
    expect(t.err()).toContain('gw whoami --help')
  })

  it('needs a gateway address for login when none is saved', async () => {
    const t = makeEnv()
    expect(await run(['login'], t.env)).toBe(2)
    expect(t.err()).toContain('--url')
  })

  it('rejects a login address that is not http or https', async () => {
    const t = makeEnv()
    expect(await run(['login', '--url', 'ftp://gw.test'], t.env)).toBe(2)
  })

  it('needs at least one namespace for token', async () => {
    const t = makeEnv()
    expect(await run(['token'], t.env)).toBe(2)
    expect(t.err()).toContain('--namespace')
  })

  it('rejects a tier that does not exist', async () => {
    const t = makeEnv()
    expect(await run(['token', '--namespace', 'a', '--tier', 'huge'], t.env)).toBe(2)
    expect(t.err()).toContain('smartest')
  })

  it('exits 2 for usage with no subcommand or a wrong one', async () => {
    const t = makeEnv()
    expect(await run(['usage'], t.env)).toBe(2)
    expect(await run(['usage', 'export'], t.env)).toBe(2)
  })

  it('exits 2 for bad usage import values', async () => {
    const t = makeEnv()
    expect(await run(['usage', 'import', '--tool', 'gemini'], t.env)).toBe(2)
    expect(await run(['usage', 'import', '--since', '2026-13-01'], t.env)).toBe(2)
    expect(await run(['usage', 'import', '--since', '2026-11-10', '--until', '2026-11-01'], t.env)).toBe(2)
  })
})
