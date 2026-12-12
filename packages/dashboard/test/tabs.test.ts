import { describe, expect, it } from 'vitest'
import { accessTabsFor, modelsTabsFor, pickTab } from '../src/tabs'

describe('accessTabsFor', () => {
  it('shows an admin all three tabs, in the order of the job', () => {
    expect(accessTabsFor('admin').map((t) => t.id)).toEqual(['namespaces', 'tokens', 'people'])
  })
  it('shows an engineer the Tokens tab only', () => {
    expect(accessTabsFor('engineer').map((t) => t.id)).toEqual(['tokens'])
  })
  it('shows a viewer nothing', () => {
    expect(accessTabsFor('viewer')).toEqual([])
  })
})

describe('modelsTabsFor', () => {
  it('shows an admin the provider keys as the third tab', () => {
    expect(modelsTabsFor('admin').map((t) => t.id)).toEqual(['tiers', 'catalog', 'keys'])
  })
  it('shows an engineer the two model tabs, not the provider keys', () => {
    expect(modelsTabsFor('engineer').map((t) => t.id)).toEqual(['tiers', 'catalog'])
  })
})

describe('pickTab', () => {
  const tabs = modelsTabsFor('admin')
  it('keeps a tab the role may see', () => expect(pickTab(tabs, 'keys')).toBe('keys'))
  it('falls back to the first tab for an unknown one or one the role may not see', () => {
    expect(pickTab(tabs, 'nope')).toBe('tiers')
    expect(pickTab(modelsTabsFor('engineer'), 'keys')).toBe('tiers')
    expect(pickTab(accessTabsFor('admin'), 'keys')).toBe('namespaces')
    expect(pickTab(tabs, undefined)).toBe('tiers')
  })
})
