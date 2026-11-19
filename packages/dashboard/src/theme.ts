// Light or dark. The dashboard opens dark (the look it was drawn for) until the person picks light,
// dark, or "follow the system", with the button in the frame (GwThemeToggle) or the three-way
// choice in Settings. The choice is not a secret, so it is kept in localStorage.
import { ref } from 'vue'

export type ThemeChoice = 'system' | 'light' | 'dark'
const KEY = 'gw-theme'

export function themeChoice(): ThemeChoice {
  const v = localStorage.getItem(KEY)
  return v === 'light' || v === 'system' ? v : 'dark'
}

/** The saved choice. Shared, so the frame button and the Settings page always agree. */
export const choice = ref<ThemeChoice>(themeChoice())
/** Whether the page is drawn dark right now. */
export const isDark = ref(false)

export function applyTheme(c: ThemeChoice = themeChoice()): void {
  isDark.value = c === 'dark' || (c === 'system' && matchMedia('(prefers-color-scheme: dark)').matches)
  document.documentElement.dataset.theme = isDark.value ? 'dark' : 'light'
}

export function setTheme(c: ThemeChoice): void {
  if (c === 'dark') localStorage.removeItem(KEY)
  else localStorage.setItem(KEY, c)
  choice.value = c
  applyTheme(c)
}

/** Switches to the other one of light and dark, and remembers it. */
export function toggleTheme(): void {
  setTheme(isDark.value ? 'light' : 'dark')
}

/** Applies the theme now and again whenever the system setting changes. */
export function watchSystemTheme(): void {
  applyTheme()
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => applyTheme())
}
