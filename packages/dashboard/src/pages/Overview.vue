<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { api, ApiError } from '../api'
import GwAttemptTrail from '../components/GwAttemptTrail.vue'
import GwFilters from '../components/GwFilters.vue'
import GwProviderIcon from '../components/GwProviderIcon.vue'
import GwShell from '../components/GwShell.vue'
import type { AlertRule } from '../alert-text'
import { delta, highlights, linePoints, spanText, type Delta } from '../compare'
import { apiQuery, fromQuery, rangeText, toQuery } from '../filters'
import { count, DASH, money, shortTime } from '../format'
import { t } from '../i18n'
import { actorName, appLabel, INSIGHTS_NAMESPACE, loadAgentOwners, LOCAL_USAGE_LINES, loadPeople, matchedCalls, shownError, type LogDetail, type Person, type LogPage, type Overview } from '../reports'
import { session } from '../session'
import { onShow } from '../use-load'
import InsightsPanel from './overview/InsightsPanel.vue'
import RankList, { type RankRow } from './overview/RankList.vue'
import SpendChart from './overview/SpendChart.vue'
import UsageLine from './overview/UsageLine.vue'

// Overview. The screen's question: "What did we spend, and on what?"
// The answer is the period's spend, the largest figure on the screen, unboxed. Under it one hairline
// grid of boxed cells: Calls, then what to notice. Then, in reading order:
// - "vs previous" on spend: the change against the range of the same length just before;
// - what to notice: up to four facts with their numbers (compare.ts), the largest change first.
//   Spend and blocked calls are not among them: the headline above already carries both;
// - spend over time as a line, with the previous range dashed behind it. The page reads again in the
//   background (use-load.ts onShow); when the range ends now, the line's last point is marked live.
//   The same panel can show spend stacked by app instead, the chosen app in the data hue;
// - the top apps, callers and models, by spend: who spent it? An automated app's row names its owner;
// - the recent failed calls, and errors and fallbacks by provider: hidden when there is nothing
//   to show, and folded into one <details> below 861px (council round 10).
// The face: the gate mark and host in the shell; money is the only bold figure.
// The signature element: the attempt trail on each failed call.
//
// Grid at 1440: 1120px of canvas in 12 columns with the 12px gutter (12 × 82.33 + 11 × 12 = 1120).
// Chart 8 columns (742) beside the totals 4 (366). Three lists at 4 each. Failures 6 + providers 6 (554 each).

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
// The report panel reads the same numbers as this page: it gets the page's own query.
const reportOpen = ref(false)
const reportFilter = ref<Record<string, string>>({})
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
 * its timer. A read still running, or an open report panel, skips this turn: the report was written
 * from the numbers shown. The limit line reads again too, since a limit may have been set meanwhile.
 */
function onAgain() {
  if (loading.value || reportOpen.value) return
  void load(true)
  void loadCaps()
}
onShow(onFirst, onAgain)

onMounted(() => {
  const mq = matchMedia(WIDE_QUERY)
  const onWidthChange = () => { wideScreen.value = mq.matches }
  mq.addEventListener('change', onWidthChange)
  onBeforeUnmount(() => mq.removeEventListener('change', onWidthChange))
})

function onReport() {
  reportFilter.value = apiQuery(filters.value, Date.now())
  reportOpen.value = true
}

function onReportClose() {
  reportOpen.value = false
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
/** For spend, errors and fallbacks a rise is the thing to notice; for calls a change is only a fact. */
interface Change extends Delta { tone: 'rise' | 'fall' | 'plain' }
function change(now: number, was: number, riseIsBad: boolean): Change {
  const d = delta(now, was)
  return { ...d, tone: d.dir === 'flat' || !riseIsBad ? 'plain' : d.dir === 'up' ? 'rise' : 'fall' }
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
  ? t('Reports written by a model come from the "Generate report" button on this page. Each report is a paid call, so it is counted here like an app.')
  : undefined))
// An automated app's row names its owner on a second line. Owners come from the access keys, which
// only admins can read; anyone else sees the row without it.
const actorRows = computed<RankRow[]>(() => (data.value?.topActors ?? []).map((r) => {
  const owner = agentOwners.value.get(r.actor)
  const sub = owner === undefined ? undefined : t('{owner}\'s automated app', { owner: actorName(owner, people.value) ?? owner })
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
    <div class="title-row">
      <h1>{{ t('Overview') }}</h1>
      <div class="title-actions">
        <RouterLink class="card-link" :to="{ path: '/logs', query: logsQuery }">{{ t('View these calls') }}</RouterLink>
        <button type="button" class="btn outline" @click="onReport">{{ t('Generate report') }}</button>
      </div>
    </div>

    <GwFilters />

    <p v-if="error && data" class="stale" role="alert">
      <span class="mark" aria-hidden="true" />{{ t('Could not refresh: {message} The numbers below are from {time}.', { message: error.message, time: shortTime(loadedAt, now) }) }}
      <button type="button" class="card-link" @click="onRetry">{{ t('Retry') }}</button>
    </p>
    <div v-if="error && !data" class="panel load-error" role="alert">
      <p><span class="mark" aria-hidden="true" />{{ error.message }} <span class="muted">{{ error.fix }}</span></p>
      <button type="button" class="card-link" @click="onRetry">{{ t('Retry') }}</button>
    </div>

    <template v-else>
      <div class="grid first">
        <section class="headline" :aria-label="t('Totals')" :aria-busy="loading && !data ? true : undefined">
          <div class="lead">
            <span class="micro">{{ t('Spend') }}</span>
            <span v-if="totals" class="money">{{ money(totals.spend) }}</span>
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
          <ul class="cells" :aria-label="t('What to notice')">
            <li class="cell">
              <span class="micro">{{ t('Calls') }}</span>
              <span class="cell-body">
                <span v-if="matchedCallsCount !== null" class="value num">{{ count(matchedCallsCount) }}</span><span v-else class="skeleton value-bar" />
                <span v-if="totals" class="note">{{ t('{n} blocked', { n: count(totals.rejected) }) }}</span>
              </span>
            </li>
            <template v-if="!empty">
              <li v-for="n in notes" :key="n.label" class="cell" :class="n.tone">
                <span class="micro">{{ n.label }}</span>
                <span class="cell-body">
                  <span class="value num"><span class="tick" aria-hidden="true" />{{ n.figure }}</span>
                  <span class="note detail" :title="n.detail">{{ n.detail }}</span>
                </span>
              </li>
            </template>
          </ul>
        </section>

        <section class="panel chart-panel">
          <header>
            <h2>{{ chartTitle }}</h2>
            <span v-if="live && data" class="live" role="status"><span class="live-dot" aria-hidden="true" />{{ t('Live, updated {time}', { time: updatedAt }) }}</span>
            <div class="chart-tools">
              <label v-if="chartKind === 'line'" class="compare"><input type="checkbox" class="switch" :checked="compare" @change="onCompare">{{ t('Vs previous') }}</label>
              <div v-else class="segmented" role="group" :aria-label="t('Draw as')">
                <button type="button" value="lines" :aria-pressed="namespaceShape === 'lines'" @click="onShape">{{ t('Lines') }}</button>
                <button type="button" value="bars" :aria-pressed="namespaceShape === 'bars'" @click="onShape">{{ t('Bars') }}</button>
              </div>
              <div class="segmented" role="group" :aria-label="t('Chart')">
                <button type="button" value="line" :aria-pressed="chartKind === 'line'" @click="onChartKind">{{ t('Over time') }}</button>
                <button type="button" value="namespace" :aria-pressed="chartKind === 'namespace'" @click="onChartKind">{{ t('By app') }}</button>
              </div>
            </div>
          </header>
          <div v-if="loading && !data" class="skeleton chart-bar" />
          <UsageLine v-else-if="chartKind === 'line'" :points="points" :metric="'spend'" :compare="compare" :live="live" :hourly="hourly" />
          <SpendChart v-else :series="data?.series ?? []" :from="span.from" :to="span.to" :selected="chosen" :order="namespaceOrder" :more-count="moreNamespaces" :shape="namespaceShape" />
        </section>
      </div>

      <h2 class="visually-hidden">{{ t('Who spent it') }}</h2>
      <div class="grid lists">
        <RankList :title="t('Apps')" :note="reportsNote" :rows="namespaceRows" :by="'spend'" :loading="loading && !data" selectable :selected="chosen" @select="onChoose" />
        <RankList :title="t('Who called')" :title-hint="t('A person or an app\'s access key.')" :rows="actorRows" :by="'spend'" :loading="loading && !data" />
        <RankList :title="t('Models')" :rows="modelRows" :by="'spend'" :loading="loading && !data" icons />
      </div>

      <details class="more-panels" :open="moreOpen" @toggle="onMoreToggle">
        <summary>{{ moreOpen ? t('Hide failures and providers') : t('Show failures and providers') }}</summary>

        <div class="grid third">
          <section class="panel failed">
            <header>
              <h2>{{ t('Recent failed calls') }}</h2>
              <RouterLink v-if="failures && failures.length" class="card-link" :to="allFailedLink">{{ t('View all') }}</RouterLink>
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
          <section v-if="data && data.providers.length >= 2" class="panel providers">
            <header><h2>{{ t('Errors and backups by provider') }}</h2></header>
            <table>
              <caption class="visually-hidden">{{ t('Errors and backups by provider') }}</caption>
              <thead>
                <tr><th scope="col">{{ t('Provider') }}</th><th scope="col" class="n">{{ t('Calls') }}</th><th scope="col" class="n">{{ t('Failed tries') }}</th><th scope="col" class="n">{{ t('Backups') }}</th></tr>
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
          <section class="panel local-panel">
            <!-- No "Reported by each machine" caption here: the aside beside the table says it in full (r11-opus 8). -->
            <header>
              <h2>{{ t('Coding tools on team laptops') }}</h2>
            </header>
            <table>
              <caption class="visually-hidden">{{ t('Coding tool use by person, tool and model, as reported by each machine') }}</caption>
              <thead>
                <tr><th scope="col">{{ t('Person') }}</th><th scope="col" class="wide">{{ t('Tool') }}</th><th scope="col" class="wide">{{ t('Model') }}</th><th scope="col" class="n wide" :title="t('Tokens are units of text a model reads and writes. They are not the access keys on the Access page.')">{{ t('Tokens in / out') }}</th><th scope="col" class="n">{{ t('Reported cost') }}</th></tr>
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
          <aside class="local-note" :aria-label="t('About coding tools on team laptops')">
            <p class="local-figure">
              <span class="label">{{ localAll ? t('Not part of the spend above') : t('Top {n} lines', { n: LOCAL_USAGE_LINES }) }}</span>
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
    <InsightsPanel :open="reportOpen" :filter="reportFilter" :range-text="rangeText(filters)" :is-admin="isAdmin" @close="onReportClose" />
  </GwShell>
</template>

<style scoped>
.title-row { margin-bottom: 16px; }
.title-row .card-link { flex: none; }
.title-actions { display: flex; align-items: center; gap: 16px; flex: none; }
.stale { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; margin-top: 12px; color: var(--muted); }
.load-error { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 16px; margin-top: 16px; }
.mark { display: inline-block; width: 8px; height: 8px; margin-right: 8px; border-radius: 50%; background: var(--negative); vertical-align: 1px; }

/* first row: the totals (4 columns, on the ground, as type) beside the chart (8 columns) */
.grid.first { margin-top: 20px; }
.headline { grid-column: span 4; display: flex; flex-direction: column; justify-content: flex-start; gap: 24px; padding: 8px 12px 8px 0; }
.lead { display: grid; gap: 4px; align-content: start; }
/* the spend: display type, not mono, the one large figure on the screen (r1-visual D1) */
.money { font-family: var(--font); font-size: 56px; line-height: 1; font-weight: 700; letter-spacing: -0.05em; font-variant-numeric: tabular-nums; margin: 4px 0 2px; }
.value { display: flex; align-items: center; gap: 8px; font: 600 28px/1 var(--font); letter-spacing: -0.03em; font-variant-numeric: tabular-nums; }
.note { color: var(--muted); font-size: var(--fs-small); line-height: 16px; }
.no-cap { margin-top: 8px; color: var(--muted); font-size: var(--fs-small); line-height: 16px; }
.no-cap .card-link { font-size: var(--fs-small); }
.finding { max-width: 42ch; }
/* a change against the previous range: the sign and an arrow carry it, the colour only adds to them */
.change { font-family: var(--font-mono); font-size: 13px; line-height: 18px; color: var(--muted); }
.change.rise { color: var(--warning); }
.change.fall { color: var(--positive); }
.change .vs { font-family: var(--font); color: var(--muted); font-size: var(--fs-small); }
/* Calls and what to notice: one hairline grid of boxed cells that share their lines (r1-visual D3).
   Each cell is a label at the top and the figure at the bottom. The dot's colour repeats what the
   label says in words ("up", "failed"). */
.cells { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); border-top: 1px solid var(--border); border-left: 1px solid var(--border); }
.cell { display: grid; align-content: space-between; gap: 12px; min-width: 0; min-height: 104px; padding: 12px 14px; border-right: 1px solid var(--border); border-bottom: 1px solid var(--border); background: var(--surface); }
.cell:last-child:nth-child(odd) { grid-column: 1 / -1; }
.cell-body { display: grid; gap: 6px; min-width: 0; }
/* two lines, then cut: the detail is the one fact the cell exists to show */
.detail { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; overflow-wrap: anywhere; }
.tick { width: 7px; height: 7px; flex: none; border-radius: 50%; background: var(--muted); }
.cell.warn .tick { background: var(--warning); }
.cell.bad .tick { background: var(--negative); }
.cell.good .tick { background: var(--positive); }
.cell.info .tick { display: none; }
.chart-tools { display: flex; align-items: center; gap: 16px; margin-left: auto; }
.compare { display: inline-flex; align-items: center; gap: 8px; color: var(--muted); font-size: var(--fs-small); cursor: pointer; }
.live { display: inline-flex; align-items: center; gap: 6px; color: var(--muted); font-size: var(--fs-small); }
.live-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--positive); }
.with-icon { display: inline-flex; align-items: center; gap: 8px; }

.money-bar { display: block; width: 180px; height: 56px; }
.value-bar { display: block; width: 72px; height: 28px; }
.chart-panel { grid-column: span 8; }
.chart-panel > header { flex-wrap: wrap; row-gap: 8px; justify-content: flex-start; }
.chart-panel h2 { white-space: nowrap; }
.chart-bar { height: 200px; }

/* "Show failures and providers" only exists below 860px (see the media query); above it the
   details element stays open and invisible, so its grids sit exactly where they used to. */
.more-panels > summary { display: none; }
.grid.lists, .grid.third { margin-top: var(--gap); }
.grid.local { margin-top: 32px; align-items: start; }
.local-panel { grid-column: span 8; }
.local-panel th:not(.n), .local-panel td:not(.n) { padding-left: 0; }
.local-note { grid-column: span 4; display: grid; gap: 12px; padding: 8px 0 0 12px; }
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
/* a hidden provider panel (r10-opus 5) can leave "Recent failed calls" alone in the row */
.grid.third > *:only-child { grid-column: 1 / -1; }
.providers, .failed { display: flex; flex-direction: column; }
.note-under { padding-top: 12px; }
tfoot th, tfoot td { padding-top: 10px; padding-bottom: 0; border-top: 1px solid var(--border); border-bottom: 0; font-weight: 500; }
tfoot th { text-align: left; font-size: var(--fs-body); color: var(--text); }
.fail :deep(.trail) { font-size: var(--fs-small); }
.fail :deep(.trail li + li::before) { width: 10px; margin: 0 6px; }
.providers td, .providers th { padding-left: 0; padding-right: 0; }
.providers td + td, .providers th + th { padding-left: 12px; }
td { vertical-align: top; padding-top: 8px; padding-bottom: 8px; }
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

@media (max-width: 1100px) {
  .headline, .chart-panel { grid-column: 1 / -1; }
  .headline { padding: 0 0 8px; }
  /* full width: Calls and the notes sit in one row of cells */
  .cells { grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); }
  .cell:last-child:nth-child(odd) { grid-column: auto; }
  .grid.lists > *, .grid.third > *, .local-panel, .local-note { grid-column: 1 / -1; }
  .local-note { padding-left: 0; }
}
@media (max-width: 860px) {
  /* folded by default (r10-opus 7); :open is forced above 860px from script, not by this rule.
     A full-width outline button with a chevron, not grey footnote text easy to miss (r11-opus 4). */
  .more-panels > summary {
    display: flex; align-items: center; justify-content: center; gap: 8px; width: 100%;
    height: var(--control-height); margin: 8px 0; padding: 0 14px; border: 1px solid var(--control);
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
  .headline { flex-direction: column; align-items: stretch; gap: 16px; }
  .cells { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .cell:last-child:nth-child(odd) { grid-column: 1 / -1; }
}
@media (max-width: 640px) {
  .chart-tools { flex-wrap: wrap; justify-content: space-between; row-gap: 8px; width: 100%; margin-left: 0; }
}
</style>
