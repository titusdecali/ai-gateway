import type { Context } from 'hono'
import { z } from 'zod'
import { TIERS } from '../catalog/tiers'
import type { Deps } from '../pipeline'
import {
  createAdminToken, createKey, createNamespace, createOwnToken, createUser, deleteKey, deleteNamespace, drainKey, getGrant, listKeys, listNamespaces,
  listTokens, listUsers, MAX_TOKEN_HOURS, readNamespacesFrom, readPage, retireKey, revokeToken, setGrant, updateNamespace, updateUser,
} from './access'
import type { AdminApp } from './app'
import { normalizeEmail, readBody, requireRole } from './session'

const noControlChars = /^[^\x00-\x1f\x7f]*$/
const text = (max: number) => z.string().trim().min(1).max(max).regex(noControlChars, 'must not hold control characters')
const email = z.string().trim().min(3).max(200).regex(/^[^@\s,;<>"()]+@[^@\s,;<>"()]+\.[^@\s,;<>"()]+$/, 'not an email address').transform(normalizeEmail)
const role = z.enum(['admin', 'engineer', 'viewer'])
const patterns = z.array(z.string().max(200)).max(100)
const tiers = z.array(z.enum(TIERS)).max(TIERS.length)
const cap = z.number().nonnegative().finite().nullable().optional()
const hours = z.number().positive().max(MAX_TOKEN_HOURS).optional()

const tokenFields = {
  label: z.string().max(200),
  allowedNamespaces: patterns,
  allowedTiers: tiers.nullable().optional(),
  allowedModels: z.array(z.string().max(300)).max(200).nullable().optional(),
  dailyCapUsd: cap,
  monthlyCapUsd: cap,
  expiresInHours: hours,
}
const adminTokenBody = z.strictObject({
  ...tokenFields,
  actorType: z.enum(['human', 'agent']),
  actorId: z.string().max(200),
  ownerId: z.string().max(200).nullable().optional(),
})
const ownTokenBody = z.strictObject(tokenFields)

/** Provider keys, namespaces, users, grants, and tokens. */
export const accessRoutes = (deps: Deps) => (app: AdminApp): void => {
  const admin = requireRole(deps, 'admin')
  const engineer = requireRole(deps, 'engineer')
  const page = (c: Context) => readPage(c.req.query('limit'), c.req.query('cursor'))

  // ---- provider keys. The secret is read once, encrypted, and never returned.
  // The provider names a key can be added for. The dashboard's provider picker reads this.
  app.get('/providers', admin, (c) => c.json({ providers: Object.keys(deps.providers) }))
  app.get('/keys', admin, async (c) => c.json(await listKeys(deps.db, page(c))))
  app.post('/keys', admin, async (c) => {
    const body = await readBody(c, z.strictObject({
      provider: z.string().min(1).max(50), label: text(100),
      secret: z.string().trim().min(1, 'is empty').max(2000).regex(noControlChars, 'must not hold control characters'),
    }))
    return c.json(await createKey(deps, body), 201)
  })
  app.post('/keys/:id/drain', admin, async (c) => {
    const body = await readBody(c, z.strictObject({ hours: z.number().int().min(1).max(720) }))
    return c.json(await drainKey(deps.db, c.req.param('id'), body.hours, deps.now()))
  })
  app.post('/keys/:id/retire', admin, async (c) => c.json(await retireKey(deps.db, c.req.param('id'), deps.masterKey)))
  app.delete('/keys/:id', admin, async (c) => {
    await deleteKey(deps.db, c.req.param('id'), deps.masterKey)
    return c.json({ ok: true })
  })

  // ---- namespaces
  app.get('/namespaces', admin, async (c) => {
    const now = deps.now()
    return c.json(await listNamespaces(deps.db, now, { ...page(c), from: readNamespacesFrom(c.req.query('from'), now) }))
  })
  app.post('/namespaces', admin, async (c) => {
    const body = await readBody(c, z.strictObject({ name: z.string().max(200) }))
    return c.json(await createNamespace(deps.db, body.name, deps.now()), 201)
  })
  app.patch('/namespaces/:name', admin, async (c) => {
    const body = await readBody(c, z.strictObject({ log_text: z.boolean().optional(), text_retention_days: z.number().int().min(1).max(3650).nullable().optional() }))
    return c.json(await updateNamespace(deps.db, c.req.param('name'), body))
  })
  app.delete('/namespaces/:name', admin, async (c) => {
    await deleteNamespace(deps.db, c.req.param('name'))
    return c.json({ ok: true })
  })

  // ---- users and grants
  app.get('/users', admin, async (c) => c.json(await listUsers(deps.db, page(c))))
  app.post('/users', admin, async (c) => {
    const body = await readBody(c, z.strictObject({ email, name: text(100), role }))
    return c.json(await createUser(deps.db, body, deps.now()), 201)
  })
  app.patch('/users/:id', admin, async (c) => {
    const body = await readBody(c, z.strictObject({ name: text(100).optional(), role: role.optional(), disabled: z.boolean().optional() }))
    return c.json(await updateUser(deps.db, c.req.param('id'), body, deps.now()))
  })
  app.get('/users/:id/grant', admin, async (c) => c.json(await getGrant(deps.db, c.req.param('id'))))
  app.put('/users/:id/grant', admin, async (c) => {
    const body = await readBody(c, z.strictObject({ allowedNamespaces: patterns, allowedTiers: tiers.nullable(), maxTtlHours: z.number().int().min(1).max(MAX_TOKEN_HOURS) }))
    return c.json(await setGrant(deps.db, c.req.param('id'), body, deps.now()))
  })

  // ---- gateway tokens. Only the creating response holds the token value.
  app.get('/tokens', engineer, async (c) => c.json(await listTokens(deps.db, c.get('user'), page(c))))
  app.post('/tokens', admin, async (c) => c.json(await createAdminToken(deps, await readBody(c, adminTokenBody)), 201))
  app.post('/tokens/mine', engineer, async (c) => c.json(await createOwnToken(deps, c.get('user'), await readBody(c, ownTokenBody)), 201))
  app.post('/tokens/:id/revoke', engineer, async (c) => c.json(await revokeToken(deps.db, c.get('user'), c.req.param('id'), deps.now())))
}
