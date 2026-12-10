// "Vs previous": this range against the range of the same length just before it.
// Pure functions, so the figures on the Overview page can be tested without a browser.
import { money, plural } from './format'
import { t } from './i18n'
import type { Overview } from './reports'

export interface Delta {
  /** Change as a share of the previous value. null when the previous value is 0, so there is no ratio. */
  ratio: number | null
  dir: 'up' | 'down' | 'flat'
  /** "+12%", "-4%", "0%", or "new" when the previous value was 0 and this one is not. */
  text: string
}

/** A change under half a percent prints as 0% and counts as flat. */
const FLAT_BELOW = 0.005

export function delta(now: number, before: number): Delta {
  if (before === 0) return now === 0 ? { ratio: 0, dir: 'flat', text: '0%' } : { ratio: null, dir: 'up', text: 'new' }
  const ratio = (now - before) / before
  if (Math.abs(ratio) < FLAT_BELOW) return { ratio, dir: 'flat', text: '0%' }
  const pct = Math.round(Math.abs(ratio) * 100)
  return { ratio, dir: ratio > 0 ? 'up' : 'down', text: `${ratio > 0 ? '+' : '-'}${pct}%` }
}

type Totals = Overview['totals']
/** Failed and rejected calls over every call the filter matched. The Overview page's own formula. */
export const errorRate = (x: Totals): number => (x.calls + x.rejected ? x.errors / (x.calls + x.rejected) : 0)
export const fallbackRate = (x: Totals): number => (x.calls ? x.fallbacks / x.calls : 0)

/** "30 days", "7 days", "24 hours": the length of a range, for "vs the previous 30 days". */
export function spanText(ms: number): string {
  const hours = Math.round(ms / 3_600_000)
  if (hours < 48) return plural(hours, 'hour')
  // Rounded up: a range that started 29.4 days ago is the "last 30 days" the page title names.
  return plural(Math.ceil(hours / 24), 'day')
}

/** One small card: a figure, what it measures, and the detail under it. */
export interface Highlight { tone: 'warn' | 'bad' | 'good' | 'info'; figure: string; label: string; detail: string }

/** A rise this large in spend or in the error rate is called out. Smaller moves are day-to-day noise. */
const NOTABLE_RISE = 0.2
/** One app or model with at least this share of the spend is called out. */
const NOTABLE_SHARE = 0.5
/** With fewer calls than this in either range, a rate is too jumpy to compare. */
const MIN_CALLS_FOR_RATE = 50
const whole = (n: number) => n.toLocaleString('en-US')

/**
 * The few things a person should notice first, most important first, at most four.
 * Every card is a fact from the report, with its numbers.
 */
export function highlights(o: Overview, spanMs: number): Highlight[] {
  const out: Highlight[] = []
  const span = spanText(spanMs)
  const cur = o.totals, p = o.previous.totals

  const spend = delta(cur.spend, p.spend)
  const against = t('{now} against {before}', { now: money(cur.spend), before: money(p.spend) })
  if (spend.ratio === null) out.push({ tone: 'info', figure: money(cur.spend), label: t('Spend, new'), detail: t('Nothing was spent in the previous {span}.', { span }) })
  else if (spend.ratio >= NOTABLE_RISE) out.push({ tone: 'warn', figure: spend.text, label: t('Spend above the previous {span}', { span }), detail: against })
  else if (spend.ratio <= -NOTABLE_RISE) out.push({ tone: 'good', figure: spend.text, label: t('Spend below the previous {span}', { span }), detail: against })

  const enough = cur.calls + cur.rejected >= MIN_CALLS_FOR_RATE && p.calls + p.rejected >= MIN_CALLS_FOR_RATE
  if (enough) {
    const er = delta(errorRate(cur), errorRate(p))
    const pct = (v: number) => `${(v * 100).toFixed(1)}%`
    if (er.ratio !== null && er.ratio >= NOTABLE_RISE) out.push({ tone: 'bad', figure: pct(errorRate(cur)), label: t('Error rate, up'), detail: t('Was {rate} before.', { rate: pct(errorRate(p)) }) })
  }

  if (cur.rejected > 0) out.push({ tone: 'warn', figure: whole(cur.rejected), label: cur.rejected === 1 ? t('Call blocked') : t('Calls blocked'), detail: t('By a spending limit or a rule.') })

  const base = cur.spendWithoutRuleChecks
  const share = (v: number) => `${Math.round((v / base) * 100)}%`
  const topModel = o.topModels[0]
  if (base > 0 && topModel && topModel.spend / base >= NOTABLE_SHARE) {
    out.push({ tone: 'info', figure: share(topModel.spend), label: t('Of spend on one model'), detail: topModel.model })
  }
  const topNs = o.topNamespaces[0]
  if (base > 0 && topNs && topNs.spend / base >= NOTABLE_SHARE) {
    out.push({ tone: 'info', figure: share(topNs.spend), label: t('Of spend in one app'), detail: topNs.namespace })
  }

  const worst = [...o.providers].sort((a, b) => b.failedAttempts - a.failedAttempts)[0]
  if (worst && worst.failedAttempts > 0) {
    const label = worst.failedAttempts === 1 ? t('Failed try at {provider}', { provider: worst.provider }) : t('Failed tries at {provider}', { provider: worst.provider })
    const detail = cur.fallbacks === 1 ? t('{n} call switched to a backup model.', { n: whole(cur.fallbacks) }) : t('{n} calls switched to a backup model.', { n: whole(cur.fallbacks) })
    out.push({ tone: 'info', figure: whole(worst.failedAttempts), label, detail })
  }
  return out.slice(0, 4)
}

export interface LinePoint { at: number; now: number | null; before: number | null }

/**
 * One point per time bucket from `from` to `to`, with this range's value and the previous range's
 * value for the bucket the same distance into its range. A bucket with no calls is 0. A bucket of
 * this range that has not started yet is null, so the line stops at the present.
 */
export function linePoints(
  o: Overview, from: number, to: number, bucketMs: number, metric: 'spend' | 'calls', nowMs: number,
): LinePoint[] {
  const current = new Map<number, number>()
  for (const r of o.series) current.set(r.bucket, (current.get(r.bucket) ?? 0) + r[metric])
  const before = new Map(o.previous.series.map((r) => [r.bucket, r[metric]]))
  const span = to - from
  const first = Math.floor(from / bucketMs) * bucketMs
  const out: LinePoint[] = []
  for (let at = first; at < to; at += bucketMs) {
    // The same clock position one span earlier. Spans are whole buckets except at the edges, so round down.
    const prevAt = Math.floor((at - span) / bucketMs) * bucketMs
    out.push({ at, now: at <= nowMs ? current.get(at) ?? 0 : null, before: before.get(prevAt) ?? 0 })
  }
  return out
}
