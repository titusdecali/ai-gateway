// Number and money formatting. Every figure on every screen goes through these.
// A missing value prints as a dash (DASH); a real zero prints as a zero.
// Digits, separators and the dollar sign are the same in English and Korean. Words and dates follow the language.
import { dateTag, t } from './i18n'

export const DASH = '—'

const counts = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })

/** A count with thousands separators: 12,480. Null or undefined is a dash. */
export function count(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return DASH
  return counts.format(n)
}

/**
 * Money in US dollars: $12.34, $1,204.50. Under one cent (but not zero) keeps two significant
 * digits, so a single call's cost reads $0.000024 and not $0.00. Null or undefined is a dash.
 */
export function money(usd: number | null | undefined): string {
  if (usd === null || usd === undefined || !Number.isFinite(usd)) return DASH
  const sign = usd < 0 ? '-' : ''
  const abs = Math.abs(usd)
  if (abs > 0 && abs < 0.01) {
    const digits = Math.min(10, Math.max(2, 1 - Math.floor(Math.log10(abs))))
    return `${sign}$${abs.toFixed(digits).replace(/0+$/, '')}`
  }
  return `${sign}$${abs.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

/** A price per million tokens, as the catalog stores it: $1.25 / 1M. */
export function perMillion(usd: number | null | undefined): string {
  if (usd === null || usd === undefined || !Number.isFinite(usd)) return DASH
  return `${money(usd)} / 1M`
}

/** Milliseconds as "840 ms" or "2.4 s". */
export function duration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return DASH
  if (ms < 1000) return `${counts.format(Math.round(ms))} ms`
  return `${(ms / 1000).toFixed(1)} s`
}

/**
 * "1 model", "3 models". In Korean the whole phrase is looked up as "{n} models", because the
 * counter word and the word order differ by noun ("모델 3개", "호출 3건").
 */
export function plural(n: number, one: string, many = `${one}s`): string {
  return t(`{n} ${n === 1 ? one : many}`, { n: count(n) })
}

/** A day as "18 Nov", or "11월 18일" in Korean. */
export function shortDate(ms: number, opts: { utc?: boolean } = {}): string {
  return new Date(ms).toLocaleDateString(dateTag(), { day: 'numeric', month: 'short', ...(opts.utc ? { timeZone: 'UTC' } : {}) })
}

/** A time as "14:52" today, or "18 Nov 14:52" on another day. */
export function shortTime(ms: number, now = Date.now()): string {
  const d = new Date(ms)
  const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
  const tag = dateTag()
  if (new Date(now).toDateString() === d.toDateString()) return time
  return `${d.toLocaleDateString(tag, { day: 'numeric', month: 'short' })} ${time}`
}
