import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import GwSelect from '../src/components/GwSelect.vue'

const options = [
  { value: 'openrouter', label: 'OpenRouter' },
  { value: 'openai', label: 'OpenAI' },
  { value: 'anthropic', label: 'Anthropic', disabled: true },
  { value: 'google', label: 'Google' },
]

function setup(modelValue: string | null = null) {
  return mount(GwSelect, { props: { modelValue, options }, attachTo: document.body })
}

const picked = (w: ReturnType<typeof setup>) => w.emitted('update:modelValue')?.map((e) => e[0])

describe('GwSelect', () => {
  it('opens with ArrowDown, on the first option when nothing is chosen', async () => {
    const w = setup()
    const button = w.get('[role="combobox"]')
    expect(button.attributes('aria-expanded')).toBe('false')
    await button.trigger('keydown', { key: 'ArrowDown' })
    expect(button.attributes('aria-expanded')).toBe('true')
    expect(button.attributes('aria-activedescendant')).toBe(w.findAll('[role="option"]')[0]!.attributes('id'))
    w.unmount()
  })

  it('moves with the arrow keys, skips a disabled option, and picks with Enter', async () => {
    const w = setup()
    const button = w.get('[role="combobox"]')
    await button.trigger('keydown', { key: 'ArrowDown' })
    await button.trigger('keydown', { key: 'ArrowDown' })
    await button.trigger('keydown', { key: 'ArrowDown' })
    // OpenRouter, OpenAI, then past the disabled Anthropic to Google.
    expect(button.attributes('aria-activedescendant')).toBe(w.findAll('[role="option"]')[3]!.attributes('id'))
    await button.trigger('keydown', { key: 'ArrowUp' })
    await button.trigger('keydown', { key: 'Enter' })
    expect(picked(w)).toEqual(['openai'])
    expect(button.attributes('aria-expanded')).toBe('false')
    w.unmount()
  })

  it('opens on the chosen option', async () => {
    const w = setup('google')
    const button = w.get('[role="combobox"]')
    expect(button.text()).toContain('Google')
    await button.trigger('keydown', { key: 'Enter' })
    expect(button.attributes('aria-activedescendant')).toBe(w.findAll('[role="option"]')[3]!.attributes('id'))
    w.unmount()
  })

  it('closes with Escape without picking', async () => {
    const w = setup()
    const button = w.get('[role="combobox"]')
    await button.trigger('keydown', { key: 'ArrowDown' })
    await button.trigger('keydown', { key: 'ArrowDown' })
    await button.trigger('keydown', { key: 'Escape' })
    expect(button.attributes('aria-expanded')).toBe('false')
    expect(picked(w)).toBeUndefined()
    w.unmount()
  })

  it('jumps to an option by its first letter', async () => {
    const w = setup()
    const button = w.get('[role="combobox"]')
    await button.trigger('keydown', { key: 'ArrowDown' })
    await button.trigger('keydown', { key: 'g' })
    await button.trigger('keydown', { key: ' ' })
    expect(picked(w)).toEqual(['google'])
    w.unmount()
  })

  it('picks with a click', async () => {
    const w = setup()
    await w.get('[role="combobox"]').trigger('click')
    await w.findAll('[role="option"]')[1]!.trigger('click')
    expect(picked(w)).toEqual(['openai'])
    w.unmount()
  })
})
