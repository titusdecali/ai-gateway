// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { applyTheme, choice, isDark, setTheme, toggleTheme } from '../src/theme'

function systemPrefersDark(dark: boolean) {
  vi.stubGlobal('matchMedia', () => ({ matches: dark, addEventListener: () => {} }))
}

describe('theme', () => {
  beforeEach(() => {
    localStorage.clear()
    systemPrefersDark(false)
    setTheme('system')
  })

  it('opens dark with nothing saved, whatever the system says', () => {
    localStorage.clear()
    applyTheme()
    expect(isDark.value).toBe(true)
    expect(document.documentElement.dataset.theme).toBe('dark')
  })

  it('follows the system setting when that is the choice', () => {
    systemPrefersDark(true)
    applyTheme()
    expect(isDark.value).toBe(true)
    expect(localStorage.getItem('gw-theme')).toBe('system')
  })

  it('toggle switches to dark, remembers it, and switches back', () => {
    toggleTheme()
    expect(isDark.value).toBe(true)
    expect(choice.value).toBe('dark')
    expect(localStorage.getItem('gw-theme')).toBeNull() // dark is the default, so nothing is saved
    toggleTheme()
    expect(isDark.value).toBe(false)
    expect(choice.value).toBe('light')
    expect(localStorage.getItem('gw-theme')).toBe('light')
    expect(document.documentElement.dataset.theme).toBe('light')
  })

  it('toggle from a dark system setting gives light', () => {
    systemPrefersDark(true)
    applyTheme()
    toggleTheme()
    expect(choice.value).toBe('light')
    expect(isDark.value).toBe(false)
  })

  it('choosing dark again forgets the saved choice', () => {
    setTheme('light')
    setTheme('dark')
    expect(localStorage.getItem('gw-theme')).toBeNull()
    expect(isDark.value).toBe(true)
  })
})
