import { beforeEach, describe, expect, it } from 'vitest'
import { plural, shortDate } from '../src/format'
import { locale, preferred, setLocale, t, toggleLocale } from '../src/i18n'

describe('i18n', () => {
  beforeEach(() => setLocale('en'))

  it('picks the first preferred language the dashboard has', () => {
    expect(preferred(['ko-KR', 'en-US'])).toBe('ko')
    expect(preferred(['en-GB', 'ko'])).toBe('en')
    expect(preferred(['fr-FR', 'ko-KR'])).toBe('ko')
    expect(preferred(['fr-FR'])).toBe('en')
    expect(preferred([])).toBe('en')
  })

  it('returns the English sentence in English and fills marks', () => {
    expect(t('Sign out')).toBe('Sign out')
    expect(t('{n} rejected', { n: 3 })).toBe('3 rejected')
  })

  it('returns Korean when there is some, and English when there is none', () => {
    setLocale('ko')
    expect(t('Sign out')).toBe('로그아웃')
    expect(t('A sentence nobody translated')).toBe('A sentence nobody translated')
    expect(document.documentElement.lang).toBe('ko')
  })

  it('remembers the choice', () => {
    toggleLocale()
    expect(locale.value).toBe('ko')
    expect(localStorage.getItem('gw-lang')).toBe('ko')
    toggleLocale()
    expect(localStorage.getItem('gw-lang')).toBe('en')
  })

  it('counts things in each language', () => {
    expect(plural(1, 'call')).toBe('1 call')
    expect(plural(1204, 'call')).toBe('1,204 calls')
    setLocale('ko')
    expect(plural(1204, 'call')).toBe('호출 1,204건')
    expect(plural(3, 'model')).toBe('모델 3개')
  })

  it('writes a day in each language', () => {
    const day = Date.UTC(2026, 10, 18, 12)
    expect(shortDate(day, { utc: true })).toBe('18 Nov')
    setLocale('ko')
    expect(shortDate(day, { utc: true })).toBe('11월 18일')
  })
})
