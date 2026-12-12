import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { askState, resetAsk } from '../src/ask'
import GwAsk from '../src/components/GwAsk.vue'
import { session } from '../src/session'

const signIn = (role: 'admin' | 'viewer') => {
  session.state = { needsSetup: false, setupNeedsCode: false, signedIn: true, user: { id: 'u1', email: 'a@example.com', name: 'Ada', role }, signIn: { email: true, emailDelivery: false, password: true, oidc: [] } }
}
const settings = (enabled: boolean) => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ enabled, model: null }), { status: 200 })))

beforeEach(() => {
  resetAsk()
  signIn('admin')
})
afterEach(() => vi.unstubAllGlobals())

describe('GwAsk', () => {
  it('opens on "/" outside a field, as a dialog named Ask, with focus in the box', async () => {
    settings(true)
    const w = mount(GwAsk, { attachTo: document.body })
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true }))
    await vi.waitFor(() => expect(document.activeElement?.id).toBe('gw-ask-q'))
    const dialog = w.get('[role="dialog"]')
    expect(dialog.attributes('aria-label')).toBe('Ask')
    expect(w.find('[aria-live="polite"]').exists()).toBe(true)
    await dialog.trigger('keydown', { key: 'Escape' })
    expect(askState.open).toBe(false)
    w.unmount()
  })

  it('draws model text as text, never as HTML, and a bar chart as a list', async () => {
    settings(true)
    askState.turns = [
      { role: 'user', content: 'Spend?' },
      { role: 'assistant', content: '<img src=x onerror=alert(1)>\n- **billing** led', model: 'm', costUsd: 0.01, range: { from: '2026-11-12', to: '2026-12-11' },
        chart: { type: 'bar', title: 'By app', unit: 'usd', labels: ['billing', 'support'], series: [{ name: 'Spend', values: [3, 1] }] } },
    ]
    askState.open = true
    const w = mount(GwAsk, { attachTo: document.body })
    await nextTick()
    expect(w.find('img').exists()).toBe(false)
    expect(w.text()).toContain('<img src=x onerror=alert(1)>')
    expect(w.get('.assistant li strong').text()).toBe('billing')
    expect(w.findAll('.bars li')).toHaveLength(2)
    expect(w.text()).toContain('$3.00')
    expect(w.text()).toContain('12 Nov to 11 Dec')
    expect(w.text()).toContain('m · $0.01')
    w.unmount()
  })

  it('says when the dates were not clear, and what the answer counted', async () => {
    settings(true)
    askState.turns = [
      { role: 'user', content: 'Spend?' },
      { role: 'assistant', content: 'Spend was $4.', model: 'm', costUsd: 0.00004, range: { from: '2026-11-12', to: '2026-12-11' },
        plan: { groupBy: null, metric: 'spend', filter: { app: 'support' }, unmatched: {}, fallback: true } },
    ]
    askState.open = true
    const w = mount(GwAsk, { attachTo: document.body })
    await nextTick()
    expect(w.text()).toContain('The dates in your question were not clear, so this covers the last 30 days.')
    expect(w.get('.by').text()).toContain('m · less than a cent')
    expect(w.get('.by').text()).toContain('12 Nov to 11 Dec · app support')
    w.unmount()
  })

  it('draws a line chart with charts.ts, and a table for the rest', async () => {
    settings(true)
    const series = [{ name: 'Calls', values: [3, 5, 4] }]
    askState.turns = [
      { role: 'user', content: 'Calls per day?' },
      { role: 'assistant', content: 'Up.', chart: { type: 'line', title: 'Calls', unit: 'calls', labels: ['1 Dec', '2 Dec', '3 Dec'], series } },
      { role: 'user', content: 'As a table?' },
      { role: 'assistant', content: 'Here.', chart: { type: 'table', title: 'Calls', unit: 'calls', labels: ['1 Dec', '2 Dec', '3 Dec'], series } },
    ]
    askState.open = true
    const w = mount(GwAsk, { attachTo: document.body })
    await nextTick()
    expect(w.find('.line svg').exists()).toBe(true)
    expect(w.findAll('tbody tr')).toHaveLength(3)
    w.unmount()
  })

  it('off: an admin can turn it on with the question, a viewer is told to ask an admin', async () => {
    settings(false)
    askState.open = true
    askState.settings = { enabled: false, model: null }
    const admin = mount(GwAsk, { attachTo: document.body })
    await nextTick()
    expect(admin.text()).toContain('Each answer is a paid AI call')
    expect(admin.text()).toContain('Turn on and ask')
    admin.unmount()

    signIn('viewer')
    const viewer = mount(GwAsk, { attachTo: document.body })
    await nextTick()
    expect(viewer.text()).toContain('Ask an admin to turn on Ask in Settings.')
    expect(viewer.find('form').exists()).toBe(false)
    viewer.unmount()
  })
})
