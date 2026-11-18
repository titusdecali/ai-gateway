// Light or dark. The dashboard follows the system setting unless the person picked one in
// Settings (Task 4 adds the switch). The choice is not a secret, so it is kept in localStorage.

export type ThemeChoice = 'system' | 'light' | 'dark'
const KEY = 'gw-theme'

export function themeChoice(): ThemeChoice {
  const v = localStorage.getItem(KEY)
  return v === 'light' || v === 'dark' ? v : 'system'
}

export function applyTheme(choice: ThemeChoice = themeChoice()): void {
  const dark = choice === 'dark' || (choice === 'system' && matchMedia('(prefers-color-scheme: dark)').matches)
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
}

export function setTheme(choice: ThemeChoice): void {
  if (choice === 'system') localStorage.removeItem(KEY)
  else localStorage.setItem(KEY, choice)
  applyTheme(choice)
}

/** Applies the theme now and again whenever the system setting changes. */
export function watchSystemTheme(): void {
  applyTheme()
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => applyTheme())
}
