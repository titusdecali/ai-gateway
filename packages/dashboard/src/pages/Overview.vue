<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { api, ApiError } from '../api'
import { askReport, canAsk } from '../ask'
import GwAttemptTrail from '../components/GwAttemptTrail.vue'
import GwFilters from '../components/GwFilters.vue'
import GwProviderIcon from '../components/GwProviderIcon.vue'
import GwShell from '../components/GwShell.vue'
import type { AlertRule } from '../alert-text'
import { delta, highlights, linePoints, spanText, type Delta } from '../compare'
import { apiQuery, fromQuery, rangeText, toQuery } from '../filters'
import { count, DASH, money, shortDate, shortTime } from '../format'
import { t } from '../i18n'
import { actorName, appLabel, INSIGHTS_NAMESPACE, loadAgentOwners, LOCAL_USAGE_LINES, loadPeople, matchedCalls, shownError, type LogDetail, type Person, type LogPage, type Overview } from '../reports'
import { session } from '../session'
import { setStatus } from '../status'
import { onShow } from '../use-load'
import RankList, { type RankRow } from './overview/RankList.vue'
import SpendChart from './overview/SpendChart.vue'
import UsageLine from './overview/UsageLine.vue'

// Overview. The screen's question: "What did we spend, and on what?"
// The answer is the period's spend, the largest figure on the screen (card .01), its 2x2 KPI strip
// below it. Then, in reading order:
// - "vs previous" on spend: the change against the range of the same length just before;
// - what to notice: up to four facts with their numbers (compare.ts), the largest change first.
//   Spend and blocked calls are not among them: the headline above already carries both;
// - spend over time as a line (card .02), with the previous range dashed behind it, a weekly column
//   strip (the one column-chart touch, A/DIRECTION.md §9) under it with the same series summed into
//   weeks, written inside each column. The page reads again in the background (use-load.ts onShow);
//   when the range ends now, the line's last point is marked live. The same panel can show spend
//   stacked by app instead, the chosen app in the data hue;
// - the top apps, callers and models, by spend (cards .03-.05): who spent it? An automated app's row
//   names its owner. Each rank row carries a thick+thin meter: the thick bar is this row's spend
//   share, the thin bar under it its calls share, so a row that is expensive for its call count stands
//   out without a second figure to read from scratch;
// - the recent failed calls (.06) and errors and fallbacks by provider (.07): hidden when there is
//   nothing to show, and folded into one <details> below 861px (council round 10).
// Index marks (.01-.07) mark the seven primary cards, in reading order, never the two cards at the
// foot (coding tools, the "not part of spend" note) and never a table row or a rank-list item
// (A/DIRECTION.md §8). A card whose header already holds a control (the chart's segmented toggle, a
// list's "All N", "View all") gets its mark inline at the end of that row, never floating over the
// control (BUILD.md's fix to A).
// The face: the gate mark and host in the shell; money is the only heavy figure, set once at 40px.
// The signature element: the attempt trail on each failed call.
//
// Grid at 1440: 1120px of canvas in 12 columns with the 16px gutter. Totals 5 columns beside the
// chart's 7 (A/mockup.html). Three lists at 4 each. Failures 7 + providers 5.

const route = useRoute()
/** This page's path in router.ts. */
const OVERVIEW_PATH = '/overview'
const filters = computed(() => fromQuery(route.query))

const data = ref<Overview | null>(null)
const loading = ref(true)
const error = ref<ApiError | null>(null)
const failures = ref<LogDetail[] | null>(null)
const failuresError = ref<ApiError | null>(null)
const people = ref<Map<string, Person>>(new Map())
const span = ref({ from: 0, to: 0 })
const chosen = ref<string | null>(null)
const loadedAt = ref(0)
let loadId = 0

const compare = ref(true)
const isAdmin = computed(() => session.state?.user?.role === 'admin')
const chartKind = ref<'line' | 'namespace'>('line')
const namespaceShape = ref<'lines' | 'bars'>('lines')
/** The range has no fixed end, so new calls keep arriving in it. */
const live = computed(() => filters.value.range !== 'custom')
/** Below this width, failures, providers and owners fold into one details element (finding r10-opus 7). */
const WIDE_QUERY = '(min-width: 861px)'
const wideScreen = ref(matchMedia(WIDE_QUERY).matches)
/** Whether the fold is open. Forced open above 860px; below it, the person's own click decides, and
 * the button's text follows it, so "Show" and "Hide" always match what is on screen (r11-opus 4). */
const moreOpen = ref(wideScreen.value)
watch(wideScreen, (w) => { moreOpen.value = w })
function onMoreToggle(e: Event) {
  moreOpen.value = (e.currentTarget as HTMLDetailsElement).open
}

/** Failed calls shown at the foot of the screen. Each needs its own request for the attempts. */
const FAILED_SHOWN = 4

/**
 * Reads the page's numbers. A background read (`quiet`) never sets `loading` and never shows an
 * error: the numbers on screen stay until newer ones arrive, and the "Live, updated" time says how old they are.
 */
async function load(quiet = false) {
  const id = ++loadId
  if (!quiet) {
    loading.value = true
    error.value = null
  }
  const now = Date.now()
  const query = apiQuery(filters.value, now)
  void loadFailures(query, id, quiet)
  try {
    const o = await api<Overview>('/overview', { query })
    if (id !== loadId) return
    span.value = { from: Number(query.from), to: query.to ? Number(query.to) : now }
    data.value = o
    error.value = null
    loadedAt.value = Date.now()
    if (!o.topNamespaces.some((n) => n.namespace === chosen.value)) chosen.value = o.topNamespaces[0]?.namespace ?? null
    pushStatus()
  } catch (e) {
    if (id !== loadId || quiet) return
    error.value = shownError(e)
  } finally {
    if (id === loadId && !quiet) loading.value = false
  }
}

async function loadFailures(query: Record<string, string>, id: number, quiet: boolean) {
  // A status filter other than "failed" leaves no failed call to show.
  if (query.status !== undefined && query.status !== 'failed') {
    failuresError.value = null
    failures.value = []
    return
  }
  try {
    const page = await api<LogPage>('/logs', { query: { ...query, status: 'failed', limit: FAILED_SHOWN } })
    const rows = await Promise.all(page.rows.map((r) => api<LogDetail>(`/logs/${encodeURIComponent(r.id)}`)))
    if (id === loadId) {
      failures.value = rows
      failuresError.value = null
    }
  } catch (e) {
    if (id === loadId && !quiet) {
      failures.value = null
      failuresError.value = shownError(e)
    }
  }
}

async function loadLookups() {
  const [p, a] = await Promise.all([loadPeople(), loadAgentOwners()])
  people.value = p
  agentOwners.value = a
}

// ---- spending limit: an admin with no enabled limit on the whole gateway is told so (the line sits under total spend) ----
/** null until loaded, and for viewers: the line never shows on a guess. */
const hasCap = ref<boolean | null>(null)
async function loadCaps() {
  if (!isAdmin.value) return
  try {
    const { rules } = await api<{ rules: AlertRule[] }>('/alert-rules')
    hasCap.value = rules.some((r) => r.enabled && r.kind === 'cap' && r.scopeType === 'all')
  } catch {
    hasCap.value = null
  }
}
const newCapLink = { path: '/alerts', query: { rule: 'new', kind: 'cap', scope: 'all' } }

// The page is kept when the person leaves it (App.vue). A new filter reads again at once; a kept
// page that is not on screen does not follow other pages' queries.
watch(() => route.query, () => { if (route.path === OVERVIEW_PATH) void load() })

function onFirst() {
  void load()
  void loadCaps()
  void loadLookups()
}

/**
 * The background read (use-load.ts onShow): on coming back, on the tab coming back into view, and on
 * its timer. A read still running skips this turn. The limit line reads again too, since a limit may
 * have been set meanwhile.
 */
function onAgain() {
  // Marks the strip as just refreshed at once from what is already on screen (GwShell clears it
  // on every navigation); load(true) below moves it again once the background read lands.
  pushStatus()
  if (loading.value) return
  void load(true)
  void loadCaps()
}
onShow(onFirst, onAgain)

/**
 * No page-specific facts: they repeated the KPI cells above in different words, and used a
 * different rounding than the KPI's own error-rate figure (r1-simplifier #1 / #5). The strip
 * shows the frame's own line only (live dot, "Live", updated time, gateway address) — this still
 * marks "updated HH:MM:SS" as moving with this page's own background reads, same as before.
 */
function pushStatus() {
  setStatus([])
}

onMounted(() => {
  const mq = matchMedia(WIDE_QUERY)
  const onWidthChange = () => { wideScreen.value = mq.matches }
  mq.addEventListener('change', onWidthChange)
  onBeforeUnmount(() => mq.removeEventListener('change', onWidthChange))
})

/** Writes a report on this page's numbers into the Ask drawer, where questions about it go below it. */
function onReport() {
  const range = rangeText(filters.value)
  // A preset's name starts with a capital ("Last 30 days"). Inside the sentence it does not.
  const inSentence = filters.value.range === 'custom' ? range : range.charAt(0).toLowerCase() + range.slice(1)
  void askReport(apiQuery(filters.value, Date.now()), t('Report on {range}', { range: inSentence }))
}

function onCompare(e: Event) {
  compare.value = (e.currentTarget as HTMLInputElement).checked
}

function onShape(e: Event) {
  namespaceShape.value = (e.currentTarget as HTMLButtonElement).value as 'lines' | 'bars'
}

function onChartKind(e: Event) {
  chartKind.value = (e.currentTarget as HTMLButtonElement).value as 'line' | 'namespace'
}

function onRetry() {
  void load()
}

// ---- headline ----
const totals = computed(() => data.value?.totals ?? null)

/** The headline figure's own element: the one-shot flash below targets it directly via WAAPI. */
const heroFigure = ref<HTMLElement | null>(null)
let heroFlash: Animation | null = null
let heroFlashAt = 0
/** A page left open on a high-traffic gateway must not flicker on every background refresh. */
const HERO_FLASH_THROTTLE_MS = 10_000

// Flashes the headline figure, but only on a real change: never on the first load (prev is
// undefined/null until a load has landed once) and never when the figure didn't actually move.
watch(() => totals.value?.spend, (next, prev) => {
  if (prev == null || next == null || next === prev) return
  flashHero()
})

/**
 * A one-shot wash over the headline figure, via element.animate() (WAAPI) so it fires exactly once
 * per real change rather than needing a reflow-hack CSS class. app.css's reduced-motion rule only
 * kills CSS transitions/animations, so this checks prefers-reduced-motion itself and skips entirely
 * when it matches — the figure already shows the new value either way.
 */
function flashHero() {
  if (!heroFigure.value || matchMedia('(prefers-reduced-motion: reduce)').matches) return
  const now = Date.now()
  if (now - heroFlashAt < HERO_FLASH_THROTTLE_MS) return
  heroFlashAt = now
  heroFlash?.cancel()
  const ease = getComputedStyle(heroFigure.value).getPropertyValue('--ease-out').trim() || 'ease-out'
  heroFlash = heroFigure.value.animate(
    [{ opacity: 0.35 }, { opacity: 0 }],
    { duration: 600, easing: ease, pseudoElement: '::after' },
  )
}
/** Every call the filter matched: counted calls plus rejected ones. Rejected calls never reach a model. */
const attempted = computed(() => (totals.value ? totals.value.calls + totals.value.rejected : 0))
/**
 * The Calls figure, counted the way "View these calls" counts them on Logs: this range's calls plus
 * the rejected ones, minus the rule-check calls (the rule-check spend is already named under Spend).
 * Without this, the two pages showed different numbers for the same range (r11-opus 3).
 */
const matchedCallsCount = computed(() => (data.value ? matchedCalls(data.value, filters.value.namespace ?? filters.value.namespaceExact) : null))

function pct(v: number | null): string {
  if (v === null) return DASH
  return `${(v * 100).toFixed(v > 0 && v < 0.01 ? 2 : 1)}%`
}

// ---- vs previous ----
const spanMs = computed(() => span.value.to - span.value.from)
const before = computed(() => data.value?.previous.totals ?? null)
const spendBeforeText = computed(() => t('vs previous {span}, {spend}', { span: spanText(spanMs.value), spend: money(before.value?.spend) }))
/** "new" is the one word delta() returns; the rest is a signed percentage. */
const changeText = (c: Delta) => (c.text === 'new' ? t('new') : c.text)
/**
 * For spend, errors and fallbacks a rise is the thing to notice; for calls a change is only a fact.
 * There is no "positive" tone: a good-direction change stays grey text with its sign, only a
 * bad-direction one takes --negative (A/DIRECTION.md §13 — no --positive token, on purpose).
 */
interface Change extends Delta { tone: 'bad' | 'plain' }
function change(now: number, was: number, riseIsBad: boolean): Change {
  const d = delta(now, was)
  const bad = riseIsBad ? d.dir === 'up' : d.dir === 'down'
  return { ...d, tone: bad ? 'bad' : 'plain' }
}
// No "vs previous" for Calls: the gateway does not send the previous range's rule-check count, so a
// delta on the matched-calls figure could not compare the same thing on both sides (r11-opus 3).
const changes = computed(() => {
  const a = totals.value, b = before.value
  if (!a || !b) return null
  return { spend: change(a.spend, b.spend, true) }
})
const ARROW = { up: '▲', down: '▼', flat: '' } as const
const notes = computed(() => (data.value && attempted.value > 0 ? highlights(data.value) : []))
const empty = computed(() => data.value !== null && attempted.value === 0)

const hourly = computed(() => spanMs.value <= 2 * 86_400_000)
const points = computed(() => (data.value
  ? linePoints(data.value, span.value.from, span.value.to, hourly.value ? 3_600_000 : 86_400_000, 'spend', loadedAt.value)
  : []))
const updatedAt = computed(() => new Date(loadedAt.value).toLocaleTimeString('en-GB'))
const chartTitle = computed(() => (hourly.value ? t('Spend per hour') : t('Spend per day')))
const ruleChecksNote = computed(() => (data.value
  ? t('{calls} on calls, {checks} checking {n} calls against your rules.', { calls: money(data.value.totals.spendWithoutRuleChecks), checks: money(data.value.ruleChecks.spend), n: count(data.value.ruleChecks.calls) })
  : ''))
const localHelp = computed(() => t('An engineer sends it with {cmd}, which reads the local logs of coding tools such as Claude Code and Codex and sends one line per day, tool and model.', { cmd: '\u0000' }).split('\u0000'))

// ---- the weekly column strip under the chart (A/DIRECTION.md §9, ACCENTS.md item 5): the same
// daily "this range" points the line chart draws, summed into 7-day buckets starting from the first
// point in range. The height never encodes the value, only the printed figure does; shown only
// alongside the line view (not the by-app bars, which already break the same total down a second way)
// and only when there is more than one week to compare, so it never just repeats the headline figure. ----
const WEEK_MS = 7 * 86_400_000
/** More than this and the columns stop being legible (A/DIRECTION.md §9); keep the most recent ones. */
const MAX_WEEK_COLS = 8
interface WeekColumn { tick: string; value: number }
const weekColumns = computed<WeekColumn[]>(() => {
  if (hourly.value) return []
  const pts = points.value
  const out: WeekColumn[] = []
  let i = 0
  while (i < pts.length) {
    const start = pts[i]!.at
    let sum = 0
    let any = false
    while (i < pts.length && pts[i]!.at < start + WEEK_MS) {
      const v = pts[i]!.now
      if (v !== null) { sum += v; any = true }
      i++
    }
    if (any) out.push({ tick: shortDate(start), value: sum })
  }
  return out.length >= 2 ? out.slice(-MAX_WEEK_COLS) : []
})
const showWeekStrip = computed(() => chartKind.value === 'line' && weekColumns.value.length >= 2)

// ---- the chart by app ----
const namespaceOrder = computed(() => (data.value?.topNamespaces ?? []).map((n) => n.namespace))
/** Namespaces the chart cannot name: the gateway names 8 and sends the rest as one "other" line. */
const SERIES_NAMESPACES = 8
const moreNamespaces = computed(() => Math.max(0, namespaceOrder.value.length - SERIES_NAMESPACES))

// ---- the lists ----
const namespaceRows = computed<RankRow[]>(() => (data.value?.topNamespaces ?? []).map((r, i) => ({
  key: r.namespace, label: appLabel(r.namespace), spend: r.spend, calls: r.calls,
  // The same colour as in the chart by namespace; past the 8 named ones, the chart's "more" grey.
  colour: i < SERIES_NAMESPACES ? `var(--cat-${i + 1})` : 'var(--chart-2)',
})))
// The gateway's report calls are not an app anyone made, so the list says what they are.
const reportsNote = computed(() => (namespaceRows.value.some((r) => r.key === INSIGHTS_NAMESPACE)
  ? t('Reports and Ask answers are paid AI calls, so they are counted here like an app.')
  : undefined))
// An automated app's row names its owner on a second line. Owners come from the access keys, which
// only admins can read; anyone else sees the row without it.
const actorRows = computed<RankRow[]>(() => (data.value?.topActors ?? []).map((r) => {
  const owner = agentOwners.value.get(r.actor)
  const sub = owner === undefined ? undefined : t('owned by {owner}', { owner: actorName(owner, people.value) ?? owner })
  return { key: r.actor, label: actorName(r.actor, people.value) ?? r.actor, spend: r.spend, calls: r.calls, sub }
}))
const modelRows = computed<RankRow[]>(() => (data.value?.topModels ?? []).map((r) => ({ key: r.model, label: r.model, spend: r.spend, calls: r.calls })))

function onChoose(key: string) {
  chosen.value = key
}

/** Automated app name to its owner's user id (admins only, see loadAgentOwners). */
const agentOwners = ref<Map<string, string>>(new Map())

// The providers' "All answered calls" line is summed from the rows above it.
const providerTotals = computed(() => {
  const ps = data.value?.providers ?? []
  return { calls: ps.reduce((a, p) => a + p.calls, 0), failedAttempts: ps.reduce((a, p) => a + p.failedAttempts, 0), fallbacks: ps.reduce((a, p) => a + p.fallbacks, 0) }
})

// ---- local agent use: reported by machines, kept apart from spend ----
const localLines = computed(() => (data.value?.localUsage ?? []).map((l) => ({
  ...l, key: `${l.user}/${l.tool}/${l.model}`, person: actorName(l.user, people.value) ?? l.user,
})))
/** The sum of the lines shown, in cents as shown, so it agrees with the rows above it. */
const localTotal = computed(() => localLines.value.reduce((a, l) => a + Math.round(l.costUsd * 100), 0) / 100)
const localAll = computed(() => localLines.value.length < LOCAL_USAGE_LINES)

// ---- links into Logs ----
const logsQuery = computed(() => toQuery(filters.value))
function failedLink(row: LogDetail) {
  return { path: '/logs', query: { ...logsQuery.value, status: 'failed', call: row.id } }
}
const failuresEmpty = computed(() => (filters.value.status && filters.value.status !== 'failed'
  ? t('The status filter shows {status} calls only.', { status: filters.value.status })
  : t('No call failed in this range.')))
const allFailedLink = computed(() => ({ path: '/logs', query: { ...logsQuery.value, status: 'failed' } }))
const providerLink = (provider: string) => ({ path: '/logs', query: { ...logsQuery.value, provider } })
const now = Date.now()
</script>

<template>
  <GwShell>
    <div class="page-head">
      <div class="page-head-row">
        <div>
          <div class="kicker">AI Gateway · {{ t('Watch') }}</div>
          <h1 class="page-title">{{ t('Overview') }}</h1>
        </div>
        <div class="page-actions">
          <RouterLink class="btn btn-ghost" :to="{ path: '/logs', query: logsQuery }">{{ t('View these calls') }} <span aria-hidden="true">→</span></RouterLink>
          <button v-if="canAsk()" type="button" class="btn btn-primary" @click="onReport">{{ t('Generate report') }}</button>
        </div>
      </div>
    </div>

    <GwFilters />

    <p v-if="error && data" class="stale" role="alert">
      <span class="mark" aria-hidden="true" />{{ t('Could not refresh: {message} The numbers below are from {time}.', { message: error.message, time: shortTime(loadedAt, now) }) }}
      <button type="button" class="card-link" @click="onRetry">{{ t('Retry') }}</button>
    </p>
    <div v-if="error && !data" class="card load-error" role="alert">
      <p><span class="mark" aria-hidden="true" />{{ error.message }} <span class="muted">{{ error.fix }}</span></p>
      <button type="button" class="card-link" @click="onRetry">{{ t('Retry') }}</button>
    </div>

    <template v-else>
      <div class="grid first">
        <section class="card headline" :aria-label="t('Totals')" :aria-busy="loading && !data ? true : undefined">
          <span class="card-index">.01</span>
          <div class="lead">
            <span class="kicker">{{ t('Spend') }}</span>
            <span v-if="totals" ref="heroFigure" class="hero-figure num">{{ money(totals.spend) }}</span>
            <span v-else class="skeleton money-bar" />
            <span v-if="changes" class="change" :class="changes.spend.tone">
              <span aria-hidden="true">{{ ARROW[changes.spend.dir] }}</span> {{ changeText(changes.spend) }} <span class="vs">{{ spendBeforeText }}</span>
            </span>
            <span v-if="data && data.ruleChecks.spend > 0" class="note">
              {{ ruleChecksNote }}
            </span>
            <p v-if="hasCap === false" class="no-cap">
              {{ t('No limit on total spend.') }} <RouterLink class="card-link" :to="newCapLink">{{ t('Set one') }}</RouterLink>
            </p>
          </div>
          <p v-if="empty" class="finding">{{ t('No calls match these filters.') }}</p>
          <ul class="kpi-strip" :aria-label="t('What to notice')">
            <li class="kpi-cell">
              <span class="kpi-label">{{ t('Calls') }}</span>
              <span class="kpi-body">
                <span v-if="matchedCallsCount !== null" class="kpi-value num">{{ count(matchedCallsCount) }}</span><span v-else class="skeleton value-bar" />
                <span v-if="totals" class="kpi-caption">{{ t('{n} blocked', { n: count(totals.rejected) }) }}</span>
              </span>
            </li>
            <template v-if="!empty">
              <li v-for="n in notes" :key="n.label" class="kpi-cell" :class="n.tone">
                <span class="kpi-label">{{ n.label }}</span>
                <span class="kpi-body">
                  <span class="kpi-value num"><span class="tick" aria-hidden="true" />{{ n.figure }}</span>
                  <span class="kpi-caption detail" :title="n.detail">{{ n.detail }}</span>
                </span>
              </li>
            </template>
          </ul>
        </section>

        <section class="card chart-card">
          <header class="card-head chart-head">
            <div>
              <h2 class="card-title">{{ chartTitle }}</h2>
              <span v-if="live && data" class="chart-live" role="status"><span class="dot" aria-hidden="true" />{{ t('Live, updated {time}', { time: updatedAt }) }}</span>
            </div>
            <div class="chart-head-right">
              <label v-if="chartKind === 'line'" class="vs-prev"><input type="checkbox" class="switch" :checked="compare" @change="onCompare">{{ t('Vs previous') }}</label>
              <div v-else class="segmented" role="group" :aria-label="t('Draw as')">
                <button type="button" class="seg" :class="{ selected: namespaceShape === 'lines' }" value="lines" :aria-pressed="namespaceShape === 'lines'" @click="onShape">{{ t('Lines') }}</button>
                <button type="button" class="seg" :class="{ selected: namespaceShape === 'bars' }" value="bars" :aria-pressed="namespaceShape === 'bars'" @click="onShape">{{ t('Bars') }}</button>
              </div>
              <div class="segmented" role="group" :aria-label="t('Chart')">
                <button type="button" class="seg" :class="{ selected: chartKind === 'line' }" value="line" :aria-pressed="chartKind === 'line'" @click="onChartKind">{{ t('Over time') }}</button>
                <button type="button" class="seg" :class="{ selected: chartKind === 'namespace' }" value="namespace" :aria-pressed="chartKind === 'namespace'" @click="onChartKind">{{ t('By app') }}</button>
              </div>
              <!-- inline, after the controls: an absolute mark here would sit on top of the segmented
                   control (BUILD.md's fix to A/mockup.html's own §8 collision) -->
              <span class="card-index inline">.02</span>
            </div>
          </header>
          <div v-if="loading && !data" class="skeleton chart-bar" />
          <UsageLine v-else-if="chartKind === 'line'" :points="points" :metric="'spend'" :compare="compare" :live="live" :hourly="hourly" />
          <SpendChart v-else :series="data?.series ?? []" :from="span.from" :to="span.to" :selected="chosen" :order="namespaceOrder" :more-count="moreNamespaces" :shape="namespaceShape" />

          <div v-if="showWeekStrip" class="week-strip">
            <div v-for="w in weekColumns" :key="w.tick" class="week-col">
              <div class="week-tick">{{ w.tick }}</div>
              <div class="block"><span class="value num">{{ money(w.value) }}</span></div>
            </div>
          </div>
          <p v-if="showWeekStrip" class="chart-caption">{{ t('Point at the chart to read one day. Weekly totals shown below — they sum to the {spend} above.', { spend: money(totals?.spend) }) }}</p>
        </section>
      </div>

      <h2 class="visually-hidden">{{ t('Who spent it') }}</h2>
      <div class="grid lists">
        <RankList index=".03" :title="t('Apps')" :note="reportsNote" :rows="namespaceRows" :by="'spend'" :loading="loading && !data" selectable :selected="chosen" @select="onChoose" />
        <RankList index=".04" :title="t('Who called')" :title-hint="t('A person or an app\'s access key.')" :rows="actorRows" :by="'spend'" :loading="loading && !data" />
        <RankList index=".05" :title="t('Models')" :rows="modelRows" :by="'spend'" :loading="loading && !data" icons />
      </div>

      <details class="more-panels" :open="moreOpen" @toggle="onMoreToggle">
        <summary>{{ moreOpen ? t('Hide failures and providers') : t('Show failures and providers') }}</summary>

        <div class="grid third">
          <section class="card failed">
            <header class="card-head">
              <h2 class="card-title">{{ t('Recent failed calls') }}</h2>
              <span class="head-right">
                <RouterLink v-if="failures && failures.length" class="card-link" :to="allFailedLink">{{ t('View all') }}</RouterLink>
                <span class="card-index inline">.06</span>
              </span>
            </header>
            <div v-if="failuresError" class="inline-error" role="alert">
              <p>{{ failuresError.message }}</p>
              <button type="button" class="card-link" @click="onRetry">{{ t('Retry') }}</button>
            </div>
            <div v-else-if="failures === null" class="rows"><div v-for="i in 3" :key="i" class="row"><span class="skeleton name-bar" /></div></div>
            <p v-else-if="failures.length === 0" class="empty">{{ failuresEmpty }}</p>
            <ol v-else class="fail-list">
              <li v-for="f in failures" :key="f.id">
                <RouterLink class="fail" :to="failedLink(f)">
                  <span class="line1"><span class="ns">{{ f.namespace === null ? DASH : appLabel(f.namespace) }}</span><span class="when num">{{ shortTime(f.time, now) }}</span></span>
                  <GwAttemptTrail :attempts="f.attempts" compact />
                </RouterLink>
              </li>
            </ol>
          </section>

          <!-- Trivial with fewer than 2 providers called: a single row has nothing to compare (r10-opus 5). -->
          <section v-if="data && data.providers.length >= 2" class="card providers">
            <header class="card-head"><h2 class="card-title">{{ t('Errors and backups by provider') }}</h2><span class="card-index">.07</span></header>
            <table class="table">
              <caption class="visually-hidden">{{ t('Errors and backups by provider') }}</caption>
              <thead>
                <tr><th scope="col">{{ t('Provider') }}</th><th scope="col" class="n num">{{ t('Calls') }}</th><th scope="col" class="n num">{{ t('Failed tries') }}</th><th scope="col" class="n num">{{ t('Backups') }}</th></tr>
              </thead>
              <tbody>
                <tr v-for="p in data.providers" :key="p.provider">
                  <td><RouterLink class="plain-link with-icon" :to="providerLink(p.provider)"><GwProviderIcon :name="p.provider" />{{ p.provider }}</RouterLink></td>
                  <td class="n num">{{ count(p.calls) }}<span class="sub">{{ t('{rate} errors', { rate: pct(p.errorRate) }) }}</span></td>
                  <td class="n num">{{ count(p.failedAttempts) }}<span class="sub">{{ pct(p.attemptFailureRate) }}</span></td>
                  <td class="n num">{{ count(p.fallbacks) }}<span class="sub">{{ pct(p.fallbackRate) }}</span></td>
                </tr>
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row">{{ t('All answered calls') }}</th>
                  <td class="n num">{{ count(providerTotals.calls) }}</td>
                  <td class="n num">{{ count(providerTotals.failedAttempts) }}</td>
                  <td class="n num">{{ count(providerTotals.fallbacks) }}</td>
                </tr>
              </tfoot>
            </table>
            <p class="meta note-under">
              {{ t('A failed try is a model that answered with an error or not at all.') }}
              <template v-if="data?.attemptsSampled">{{ t('Counted over the newest 50,000 calls.') }}</template>
            </p>
          </section>
        </div>

        <div v-if="localLines.length > 0" class="grid local">
          <section class="card local-panel">
            <!-- No "Reported by each machine" caption here: the aside beside the table says it in full (r11-opus 8).
                 No index mark: an auxiliary card, not one of the seven primary ones (A/DIRECTION.md §8). -->
            <header class="card-head">
              <h2 class="card-title">{{ t('Coding tools on team laptops') }}</h2>
            </header>
            <table class="table">
              <caption class="visually-hidden">{{ t('Coding tool use by person, tool and model, as reported by each machine') }}</caption>
              <thead>
                <tr><th scope="col">{{ t('Person') }}</th><th scope="col" class="wide">{{ t('Tool') }}</th><th scope="col" class="wide">{{ t('Model') }}</th><th scope="col" class="n num wide" :title="t('Tokens are units of text a model reads and writes. They are not the access keys on the Access page.')">{{ t('Tokens in / out') }}</th><th scope="col" class="n num">{{ t('Reported cost') }}</th></tr>
              </thead>
              <tbody>
                <tr v-for="l in localLines" :key="l.key">
                  <td>{{ l.person }}<span class="sub phone">{{ l.tool }} · {{ l.model }}</span></td>
                  <td class="wide">{{ l.tool }}</td>
                  <td class="wide muted">{{ l.model }}</td>
                  <td class="n num wide">{{ count(l.inputTokens) }} / {{ count(l.outputTokens) }}</td>
                  <td class="n num">{{ money(l.costUsd) }}</td>
                </tr>
              </tbody>
            </table>
          </section>
          <aside class="card local-note" :aria-label="t('About coding tools on team laptops')">
            <p class="local-figure">
              <span class="kicker">{{ localAll ? t('Not part of the spend above') : t('Top {n} lines', { n: LOCAL_USAGE_LINES }) }}</span>
              <span class="value num">{{ money(localTotal) }}</span>
            </p>
            <p>{{ t('Reported by each machine. Not measured by the gateway. Not counted in spend, spending limits, or alerts.') }}</p>
            <!-- The engineer paragraph moves out of a finance manager's way, behind a disclosure (r11-opus 8). -->
            <details class="local-help">
              <summary>{{ t('For engineers: how laptops report') }}</summary>
              <p class="muted">{{ localHelp[0] }}<code>gw usage import</code>{{ localHelp[1] }}</p>
            </details>
          </aside>
        </div>
      </details>
    </template>
  </GwShell>
</template>

<style scoped>
/* .page-head, .page-head-row, .page-actions, .filters-row: shared rules in styles/app.css. */
.stale { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; margin-top: 12px; color: var(--muted); }
.load-error { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 16px; margin-top: 16px; }
.mark { display: inline-block; width: 8px; height: 8px; margin-right: 8px; border-radius: 50%; background: var(--negative); vertical-align: 1px; }

/* first row: the totals (card .01, 5 columns) beside the chart (card .02, 7 columns) — A/mockup.html */
/* start, not stretch: the chart card (with the week-strip) runs taller than the spend card, and a
   stretched card only leaves dead space at its own foot (coordinator review, desktop screenshot). */
.grid.first { margin-top: 20px; align-items: start; }
.headline { grid-column: span 5; display: flex; flex-direction: column; justify-content: flex-start; gap: 24px; }
.lead { display: grid; gap: 4px; align-content: start; }
.lead > .kicker { margin-bottom: 2px; }
/* app.css's .hero-figure sets size/weight only; its own line-height and gap to "vs previous" below
   are this card's to set (coordinator review: they were crowding at the default line-height). */
.hero-figure { line-height: 1; margin: 2px 0 8px; position: relative; }
/* the one-shot flash on a real spend change (script's flashHero): this ::after only sizes and
   colours the wash; its opacity is driven by element.animate(), never a CSS transition. */
.hero-figure::after { content: ''; position: absolute; inset: 0; background: var(--highlight); opacity: 0; pointer-events: none; border-radius: var(--radius-chip); }
.kpi-body { display: grid; gap: 6px; min-width: 0; }
.no-cap { margin-top: 8px; color: var(--muted); font-size: 12px; line-height: 16px; }
.no-cap .card-link { font-size: 12px; }
.finding { max-width: 42ch; color: var(--muted); }
/* a change against the previous range: the sign and an arrow carry it; only a bad-direction change
   gets --negative, a good-direction one stays grey text with its sign (A/DIRECTION.md §13) */
.change { font-family: var(--font-mono); font-size: 13px; line-height: 18px; color: var(--muted); }
.change.bad { color: var(--negative); }
.change .vs { font-family: var(--font-sans); color: var(--muted); font-size: 12px; }
/* two lines, then cut: the detail is the one fact the cell exists to show */
.detail { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; overflow-wrap: anywhere; }
.tick { width: 7px; height: 7px; flex: none; display: inline-block; border-radius: 50%; background: var(--muted); margin-right: 6px; vertical-align: 1px; }
.kpi-cell.bad .tick { background: var(--negative); }
.kpi-cell.info .tick { display: none; }
/* an odd number of cells (Calls, plus 0-4 highlight cells) leaves no half-empty row */
.kpi-strip { grid-template-columns: repeat(2, minmax(0, 1fr)); margin-top: 18px; }
/* KPI figures are the heavy display face, not mono. These spans also carry .num (tabular digits),
   whose shared rule sets mono, so the face is set again here. */
.kpi-value { font-family: var(--font-sans); }
.kpi-cell:last-child:nth-child(odd) { grid-column: 1 / -1; border-right: none; }
.chart-head { align-items: flex-start; }
.chart-head .dot { width: 6px; height: 6px; border-radius: 50%; background: var(--accent); display: inline-block; margin-right: 6px; }
:root[data-theme="light"] .chart-head .dot { background: var(--selected-fill); }
.chart-live { display: inline-flex; align-items: center; font-size: 12px; color: var(--muted); margin-top: 4px; }
.chart-head-right { display: flex; align-items: center; gap: 14px; }
.vs-prev { display: inline-flex; align-items: center; gap: 8px; color: var(--muted); font-size: 13px; cursor: pointer; }
.with-icon { display: inline-flex; align-items: center; gap: 8px; }
/* an index mark beside a header's own control sits inline, after it — never floating over it
   (BUILD.md's fix to A/mockup.html §8) */
.head-right { display: flex; align-items: center; gap: 14px; }
.card-index.inline, .chart-head-right .card-index { position: static; top: auto; right: auto; }

.money-bar { display: block; width: 180px; height: 48px; }
.value-bar { display: block; width: 72px; height: 26px; }
.chart-card { grid-column: span 7; }
.chart-card > .card-head { flex-wrap: wrap; row-gap: 8px; justify-content: flex-start; }
.chart-card h2 { white-space: nowrap; }
.chart-bar { height: 200px; }
.chart-caption { margin-top: 10px; font-size: 12px; color: var(--faint); }

/* "Show failures and providers" only exists below 860px (see the media query); above it the
   details element stays open and invisible, so its grids sit exactly where they used to. */
.more-panels > summary { display: none; }
.grid.lists, .grid.third { margin-top: var(--gap); }
.grid.local { margin-top: 32px; align-items: start; }
.local-panel { grid-column: span 8; }
.local-panel th:not(.num), .local-panel td:not(.num) { padding-left: 0; }
.local-note { grid-column: span 4; display: grid; gap: 12px; }
.local-figure { display: grid; gap: 2px; }
.local-note code { font-family: var(--font-mono); font-size: 13px; }
.local-help summary { cursor: pointer; color: var(--muted); }
.local-help[open] summary { margin-bottom: 8px; }
.local-panel .sub.phone { display: none; }
@media (max-width: 640px) {
  /* a phone keeps the person and the cost; the tool and model move under the person */
  .local-panel .wide { display: none; }
  .local-panel .sub.phone { display: block; }
}
.grid.lists > * { grid-column: span 4; }
.grid.third > * { grid-column: span 6; }
/* a hidden provider card (r10-opus 5) can leave "Recent failed calls" alone in the row */
.grid.third > *:only-child { grid-column: 1 / -1; }
.providers, .failed { display: flex; flex-direction: column; }
.note-under { padding-top: 12px; font-size: 12px; color: var(--faint); }
tfoot th, tfoot td { padding-top: 10px; padding-bottom: 0; border-top: 1px solid var(--rule-strong); border-bottom: 0; font-weight: 600; }
tfoot th { text-align: left; font-size: 14px; color: var(--text); }
.fail :deep(.trail) { font-size: 12px; }
.fail :deep(.trail li + li::before) { width: 10px; margin: 0 6px; }
.providers td, .providers th { padding-left: 0; padding-right: 0; }
.providers td + td, .providers th + th { padding-left: 12px; }
.who { overflow-wrap: anywhere; }
.plain-link:hover { text-decoration: underline; text-underline-offset: 3px; }

.fail-list li + li { border-top: 1px solid var(--rule); }
.fail { display: grid; gap: 4px; padding: 8px 0; }
.line1 { display: flex; justify-content: space-between; gap: 12px; }
.fail:hover .ns { text-decoration: underline; text-underline-offset: 3px; }
.when { color: var(--muted); white-space: nowrap; }
.inline-error { display: flex; justify-content: space-between; gap: 12px; color: var(--muted); }
.name-bar { display: block; width: 60%; height: 14px; }
.row { min-height: 44px; }

/* the weekly column strip: a fixed-height band, the figure printed inside each column — the column
   height never encodes the value (A/DIRECTION.md §9) */
.week-strip { display: grid; grid-auto-flow: column; grid-auto-columns: 1fr; gap: 8px; height: 72px; margin-top: 18px; }
.week-col { display: flex; flex-direction: column; }
.week-col .week-tick { font-family: var(--font-mono); font-size: 10px; color: var(--faint); margin-bottom: 4px; white-space: nowrap; }
.week-col .block { flex: 1; background: var(--raised); border-top: 2px solid var(--accent); display: flex; align-items: flex-start; justify-content: center; padding-top: 6px; border-radius: 0 0 2px 2px; }
:root[data-theme="light"] .week-col .block { border-top-color: var(--selected-fill); }
.week-col .block .value { font-family: var(--font-mono); font-size: 11px; font-weight: 600; color: var(--text); }

@media (max-width: 1100px) {
  .headline, .chart-card { grid-column: 1 / -1; }
  /* full width: Calls and the notes sit in one row of cells */
  .kpi-strip { grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); }
  .kpi-cell:last-child:nth-child(odd) { grid-column: auto; }
  .grid.lists > *, .grid.third > *, .local-panel, .local-note { grid-column: 1 / -1; }
}
@media (max-width: 860px) {
  /* folded by default (r10-opus 7); :open is forced above 860px from script, not by this rule.
     A full-width outline button with a chevron, not grey footnote text easy to miss (r11-opus 4). */
  .more-panels > summary {
    display: flex; align-items: center; justify-content: center; gap: 8px; width: 100%;
    height: var(--control-height); margin: 8px 0; padding: 0 14px; border: 1px dashed var(--border-strong);
    border-radius: var(--radius-control); background: var(--surface); color: var(--text); font-weight: 500; cursor: pointer;
  }
  .more-panels > summary::after {
    content: ""; width: 12px; height: 12px; flex: none; background: currentColor;
    -webkit-mask: var(--chevron) center / 12px no-repeat; mask: var(--chevron) center / 12px no-repeat;
    transform: rotate(90deg); transition: transform var(--t-ui) var(--ease-out);
  }
  .more-panels[open] > summary { margin-bottom: 4px; }
  .more-panels[open] > summary::after { transform: rotate(-90deg); }
}
@media (max-width: 480px) {
  .page-head-row { flex-direction: column; align-items: stretch; gap: 16px; }
  .kpi-strip { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .kpi-cell:last-child:nth-child(odd) { grid-column: 1 / -1; }
}
@media (max-width: 640px) {
  .chart-head-right { flex-wrap: wrap; justify-content: space-between; row-gap: 8px; width: 100%; }
  /* the controls alone fill this wrapped row, so the index mark that follows them would drop to
     its own orphan line with nothing beside it (r1-devil #4 / r1-simplifier #2) — drop it here. */
  .chart-head-right .card-index { display: none; }
}
</style>
