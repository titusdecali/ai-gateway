// English and Korean.
//
// The English sentence is the key: `t('Sign out')`, `t('{n} rejected', { n })`. A sentence with no
// Korean yet shows in English, so a missed line is readable and never blank. The Korean text lives in
// src/locales/ko/*.ts, one file per page, each a plain object from the English sentence to the Korean.
//
// The first visit follows the browser's preferred language (Korean when it is the first one the
// dashboard has, English otherwise). After a person picks one with the button in the frame
// (GwLangToggle), that choice is kept in localStorage. It is not a secret.
//
// `t` reads the current language each time it runs, so text in a template or a computed value
// changes at once when the language does. Do not store a translated string in a plain variable.
//
// What stays in English: names a person typed (an app's short name, a label), model ids, the
// gateway's own error text, and log values such as a status or an error code.
import { ref } from 'vue'

export type Locale = 'en' | 'ko'
const KEY = 'gw-lang'

const files = import.meta.glob<Record<string, string>>('./locales/ko/*.ts', { eager: true, import: 'default' })
const KO: Record<string, string> = Object.assign({}, ...Object.values(files))

/** The language for a browser's list of preferred languages: the first one the dashboard has. */
export function preferred(languages: readonly string[]): Locale {
  for (const tag of languages) {
    const base = tag.toLowerCase().split('-')[0]
    if (base === 'ko') return 'ko'
    if (base === 'en') return 'en'
  }
  return 'en'
}

function initial(): Locale {
  const saved = localStorage.getItem(KEY)
  if (saved === 'en' || saved === 'ko') return saved
  return preferred(navigator.languages?.length ? navigator.languages : [navigator.language ?? 'en'])
}

export const locale = ref<Locale>(initial())

function apply(): void {
  document.documentElement.lang = locale.value
}
apply()

export function setLocale(next: Locale): void {
  localStorage.setItem(KEY, next)
  locale.value = next
  apply()
}

/** Switches to the other language and remembers it. */
export function toggleLocale(): void {
  setLocale(locale.value === 'en' ? 'ko' : 'en')
}

/** The text in the current language. `{name}` marks are filled from `vars`. */
export function t(english: string, vars?: Record<string, string | number>): string {
  const text = locale.value === 'ko' ? KO[english] ?? english : english
  if (!vars) return text
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? String(vars[name]) : whole))
}

/** True when Korean text exists for this English sentence. For tests. */
export const hasKorean = (english: string): boolean => english in KO

/** The tag for dates and times: "18 Nov" in English, "11월 18일" in Korean. Times are 24-hour in both. */
export const dateTag = (): string => (locale.value === 'ko' ? 'ko-KR' : 'en-GB')
