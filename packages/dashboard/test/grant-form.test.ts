import { describe, expect, it } from 'vitest'
import { buildGrantRequest, personTint } from '../src/grant-form'

describe('buildGrantRequest', () => {
  it('builds the grant: patterns, chosen tiers, and hours', () => {
    expect(buildGrantRequest({ namespaces: 'eng.*, ops.docs', tiers: ['cheapest'], maxHours: '72' })).toEqual({
      ok: true, body: { allowedNamespaces: ['eng.*', 'ops.docs'], allowedTiers: ['cheapest'], maxTtlHours: 72 },
    })
  })
  it('no tier chosen sends null: every tier', () => {
    expect(buildGrantRequest({ namespaces: '*', tiers: [], maxHours: '24' })).toMatchObject({ ok: true, body: { allowedTiers: null } })
  })
  it('names each wrong field', () => {
    const r = buildGrantRequest({ namespaces: ' ', tiers: [], maxHours: '0' })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(Object.keys(r.errors).sort()).toEqual(['maxHours', 'namespaces'])
    expect(buildGrantRequest({ namespaces: 'a', tiers: [], maxHours: '1.5' }).ok).toBe(false)
    expect(buildGrantRequest({ namespaces: 'a', tiers: [], maxHours: '87601' }).ok).toBe(false)
  })
})

describe('personTint', () => {
  it('is the same for the same name and differs between names', () => {
    expect(personTint('Mira')).toBe(personTint('Mira'))
    expect(personTint('Mira')).not.toBe(personTint('Tomás'))
  })
})
