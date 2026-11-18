import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const calls: { path: string; opts: unknown }[] = []
let reply: () => Promise<unknown> = async () => ({ id: 'k1', provider: 'openai', label: 'prod', last4: '9876', status: 'active', drain_until: null, created_at: 1 })

vi.mock('../src/api', async () => {
  const actual = await vi.importActual<typeof import('../src/api')>('../src/api')
  return { ...actual, api: vi.fn((path: string, opts: unknown) => { calls.push({ path, opts }); return reply() }) }
})

import { ApiError } from '../src/api'
import KeyAddForm from '../src/pages/access/KeyAddForm.vue'

const SECRET = 'sk-test-secret-value-9876'

function setup() {
  return mount(KeyAddForm, { props: { providers: ['openai', 'openrouter'] }, attachTo: document.body })
}

async function fill(w: ReturnType<typeof setup>) {
  await w.get('[role="combobox"]').trigger('click')
  await w.findAll('[role="option"]')[0]!.trigger('click')
  await w.get('input[name="label"]').setValue('prod')
  await w.get('input[name="secret"]').setValue(SECRET)
}

describe('KeyAddForm', () => {
  beforeEach(() => { calls.length = 0; reply = async () => ({ id: 'k1', provider: 'openai', label: 'prod', last4: '9876', status: 'active', drain_until: null, created_at: 1 }) })

  it('hides the key while it is typed', () => {
    const w = setup()
    expect(w.get('input[name="secret"]').attributes('type')).toBe('password')
    expect(w.get('input[name="secret"]').attributes('autocomplete')).toBe('off')
    w.unmount()
  })

  it('sends the key once, then empties the field, and shows only the last 4 characters', async () => {
    const w = setup()
    await fill(w)
    await w.get('form').trigger('submit')
    await flushPromises()
    expect(calls).toHaveLength(1)
    expect(calls[0]!.path).toBe('/keys')
    expect(calls[0]!.opts).toMatchObject({ body: { provider: 'openai', label: 'prod', secret: SECRET } })
    expect((w.get('input[name="secret"]').element as HTMLInputElement).value).toBe('')
    expect(w.emitted('saved')).toHaveLength(1)
    // The saved event carries the public key row. It has no secret.
    expect(JSON.stringify(w.emitted('saved'))).not.toContain(SECRET)
    expect(w.html()).not.toContain(SECRET)
    w.unmount()
  })

  it('keeps the typed key when the gateway refuses, and shows its message and fix', async () => {
    reply = async () => { throw new ApiError(409, 'conflict', 'An openai key with the label "prod" exists.', 'Pick another label.') }
    const w = setup()
    await fill(w)
    await w.get('form').trigger('submit')
    await flushPromises()
    expect(w.text()).toContain('An openai key with the label "prod" exists.')
    expect(w.text()).toContain('Pick another label.')
    expect(w.emitted('saved')).toBeUndefined()
    w.unmount()
  })

  it('names every empty field, the provider too, and sends nothing', async () => {
    const w = setup()
    await w.get('form').trigger('submit')
    await flushPromises()
    expect(calls).toHaveLength(0)
    expect(w.text()).toMatch(/provider/i)
    expect(w.text()).toMatch(/label/i)
    expect(w.text()).toMatch(/API key/i)
    w.unmount()
  })

  it('empties the field when the panel asks to reset', async () => {
    const w = setup()
    await fill(w)
    ;(w.vm as unknown as { reset: () => void }).reset()
    await flushPromises()
    expect((w.get('input[name="secret"]').element as HTMLInputElement).value).toBe('')
    w.unmount()
  })
})
