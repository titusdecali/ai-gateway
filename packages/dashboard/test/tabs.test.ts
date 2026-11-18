import { describe, expect, it } from 'vitest'
import { accessTabsFor, modelsTabsFor, pickTab } from '../src/tabs'

describe('accessTabsFor', () => {
  it('shows an admin all four tabs, in the order of the job', () => {
    expect(accessTabsFor('admin').map((t) => t.id)).toEqual(['tokens', 'keys', 'namespaces', 'people'])
  })
  it('shows an engineer the Tokens tab only', () => {
    expect(accessTabsFor('engineer').map((t) => t.id)).toEqual(['tokens'])
  })
  it('shows a viewer nothing', () => {
    expect(accessTabsFor('viewer')).toEqual([])
  })
})

describe('modelsTabsFor', () => {
  it('shows an admin and an engineer the same three tabs', () => {
    expect(modelsTabsFor('admin').map((t) => t.id)).toEqual(['tiers', 'catalog', 'sync'])
    expect(modelsTabsFor('engineer').map((t) => t.id)).toEqual(['tiers', 'catalog', 'sync'])
  })
})

describe('pickTab', () => {
  const tabs = accessTabsFor('admin')
  it('keeps a tab the role may see', () => expect(pickTab(tabs, 'keys')).toBe('keys'))
  it('falls back to the first tab for an unknown one or one the role may not see', () => {
    expect(pickTab(tabs, 'nope')).toBe('tokens')
    expect(pickTab(accessTabsFor('engineer'), 'keys')).toBe('tokens')
    expect(pickTab(tabs, undefined)).toBe('tokens')
  })
})
