import { afterEach, describe, expect, it } from 'vitest'
import type { RouteLocationNormalized } from 'vue-router'
import type { GatewayState, Role } from '../src/api'
import { guard } from '../src/router'
import { session } from '../src/session'

const signedIn = (role: Role): GatewayState => ({
  needsSetup: false, setupNeedsCode: false, signedIn: true, user: { id: 'u1', email: 'a@example.com', name: 'A', role },
  signIn: { email: true, password: true, emailDelivery: false, oidc: [] },
})
const to = (name: string, path: string) => ({ name, path, fullPath: path, query: {} }) as unknown as RouteLocationNormalized

afterEach(() => { session.state = null })

describe('guard', () => {
  it('lets an admin open setup after setup is done', async () => {
    session.state = signedIn('admin')
    expect(await guard(to('setup', '/setup'))).toBeNull()
  })

  it('sends anyone else from setup to their own start page', async () => {
    session.state = signedIn('viewer')
    expect(await guard(to('setup', '/setup'))).toBe('/overview')
    session.state = signedIn('engineer')
    expect(await guard(to('setup', '/setup'))).not.toBe('/setup')
  })

  it('keeps a fresh gateway on setup', async () => {
    session.state = { ...signedIn('admin'), needsSetup: true, signedIn: false, user: undefined }
    expect(await guard(to('overview', '/overview'))).toBe('/setup')
  })
})
