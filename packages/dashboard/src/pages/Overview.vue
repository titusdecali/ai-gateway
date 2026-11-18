<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { api, ApiError } from '../api'
import GwAttemptTrail from '../components/GwAttemptTrail.vue'
import GwFilters from '../components/GwFilters.vue'
import GwShell from '../components/GwShell.vue'
import { apiQuery, fromQuery, rangeText, toQuery } from '../filters'
import { count, DASH, money, plural, shortTime } from '../format'
import { actorName, loadAgentOwners, LOCAL_USAGE_LINES, loadPeople, shownError, type LogDetail, type Person, type LogPage, type Overview } from '../reports'
import RankList, { type RankRow } from './overview/RankList.vue'
import SpendChart from './overview/SpendChart.vue'

// Overview. The screen's question: "What did we spend, and on what?"
// The answer is the period's spend, the largest figure on the screen, with calls, the error rate
// and the fallback rate beside it as type. Then, in reading order:
// - spend per day, stacked by namespace, with the chosen namespace in the one data hue;
// - errors and fallbacks by provider, beside the chart: is a provider letting calls down?
// - the top namespaces, actors and models, by spend or by calls: who spent it?
// - agent spend by owner: which person answers for which agents?
// - the recent failed calls with their attempt trail, each one a link into Logs.
// The face: the gate mark and host in the shell; money is the only bold figure.
// The signature element: the attempt trail on each failed call.
//
// Grid at 1440: 1120px of canvas in 12 columns with the 12px gutter (12 × 82.33 + 11 × 12 = 1120).
// Chart 8 columns (742) + providers 4 (366). Three lists at 4 each. Owners 6 + failures 6 (554 each).

const route = useRoute()
const filters = computed(() => fromQuery(route.query))

const data = ref<Overview | null>(null)
const loading = ref(true)
const error = ref<ApiError | null>(null)
const failures = ref<LogDetail[] | null>(null)
const failuresError = ref<ApiError | null>(null)
const people = ref<Map<string, Person>>(new Map())
const span = ref({ from: 0, to: 0 })
const by = ref<'spend' | 'calls'>('spend')
const chosen = ref<string | null>(null)
const loadedAt = ref(0)
let loadId = 0

/** Failed calls shown at the foot of the screen. Each needs its own request for the attempts. */
const FAILED_SHOWN = 4

async function load() {
  const id = ++loadId
  loading.value = true
  error.value = null
  const now = Date.now()
  const query = apiQuery(filters.value, now)
  span.value = { from: Number(query.from), to: query.to ? Number(query.to) : now }
  void loadFailures(query, id)
  try {
    const o = await api<Overview>('/overview', { query })
    if (id !== loadId) return
    data.value = o
    loadedAt.value = Date.now()
    if (!o.topNamespaces.some((n) => n.namespace === chosen.value)) chosen.value = o.topNamespaces[0]?.namespace ?? null
  } catch (e) {
    if (id !== loadId) return
    error.value = shownError(e)
  } finally {
    if (id === loadId) loading.value = false
  }
}

async function loadFailures(query: Record<string, string>, id: number) {
  failuresError.value = null
  // A status filter other than "failed" leaves no failed call to show.
  if (query.status !== undefined && query.status !== 'failed') {
    failures.value = []
    return
  }
  try {
    const page = await api<LogPage>('/logs', { query: { ...query, status: 'failed', limit: FAILED_SHOWN } })
    const rows = await Promise.all(page.rows.map((r) => api<LogDetail>(`/logs/${encodeURIComponent(r.id)}`)))
    if (id === loadId) failures.value = rows
  } catch (e) {
    if (id === loadId) {
      failures.value = null
      failuresError.value = shownError(e)
    }
  }
}

onMounted(async () => {
  const [p, a] = await Promise.all([loadPeople(), loadAgentOwners()])
  people.value = p
  agentOwners.value = a
})
watch(() => route.query, load, { immediate: true })

function onRetry() {
  void load()
}

// ---- headline ----
const t = computed(() => data.value?.totals ?? null)
/** Every call the filter matched: counted calls plus rejected ones. Rejected calls never reach a model. */
const attempted = computed(() => (t.value ? t.value.calls + t.value.rejected : 0))
const errorRate = computed(() => (t.value && attempted.value ? t.value.errors / attempted.value : null))
const fallbackRate = computed(() => (t.value && t.value.calls ? t.value.fallbacks / t.value.calls : null))
const failedCount = computed(() => (t.value ? t.value.errors - t.value.rejected : 0))

function pct(v: number | null): string {
  if (v === null) return DASH
  return `${(v * 100).toFixed(v > 0 && v < 0.01 ? 2 : 1)}%`
}

const finding = computed(() => {
  const o = data.value
  if (!o) return ''
  if (attempted.value === 0) return 'No calls match these filters.'
  const parts: string[] = []
  const topNs = o.topNamespaces[0]
  if (topNs && o.totals.spendWithoutRuleChecks > 0) {
    parts.push(`${topNs.namespace} is ${Math.round((topNs.spend / o.totals.spendWithoutRuleChecks) * 100)}% of the spend.`)
  }
  const worst = [...o.providers].sort((a, b) => b.failedAttempts - a.failedAttempts)[0]
  if (worst && worst.failedAttempts > 0) {
    parts.push(`${worst.provider} failed ${plural(worst.failedAttempts, 'attempt')}; ${plural(o.totals.fallbacks, 'call')} fell back to another model.`)
  }
  if (o.totals.rejected > 0) parts.push(`${plural(o.totals.rejected, 'call')} rejected by a cap or a rule.`)
  return parts.join(' ')
})

// ---- the lists ----
const namespaceRows = computed<RankRow[]>(() => (data.value?.topNamespaces ?? []).map((r) => ({ key: r.namespace, label: r.namespace, spend: r.spend, calls: r.calls })))
const actorRows = computed<RankRow[]>(() => (data.value?.topActors ?? []).map((r) => ({ key: r.actor, label: actorName(r.actor, people.value) ?? r.actor, spend: r.spend, calls: r.calls })))
const modelRows = computed<RankRow[]>(() => (data.value?.topModels ?? []).map((r) => ({ key: r.model, label: r.model, spend: r.spend, calls: r.calls })))

function onBy(e: Event) {
  by.value = (e.currentTarget as HTMLButtonElement).value as 'spend' | 'calls'
}

function onChoose(key: string) {
  chosen.value = key
}

// ---- owners ----
// Each owner, then their agents (from the top actors, matched through the tokens), then their own
// calls. Agents outside the top actors, or with no token to match, are summed as "other agents".
interface OwnerLine { key: string; label: string; spend: number; calls: number; kind: 'owner' | 'agent' | 'own' }
const ownerLines = computed<OwnerLine[]>(() => {
  const o = data.value
  if (!o) return []
  const out: OwnerLine[] = []
  for (const w of o.agentsByOwner) {
    const name = actorName(w.owner, people.value) ?? w.owner
    out.push({ key: w.owner, label: name, spend: w.spend, calls: w.calls, kind: 'owner' })
    const agentSpend = w.spend - w.ownSpend
    const agentCalls = w.calls - w.ownCalls
    const known = o.topActors.filter((a) => agentOwners.value.get(a.actor) === w.owner)
    for (const a of known) out.push({ key: `${w.owner}/${a.actor}`, label: a.actor, spend: a.spend, calls: a.calls, kind: 'agent' })
    const restSpend = agentSpend - known.reduce((x, a) => x + a.spend, 0)
    const restCalls = agentCalls - known.reduce((x, a) => x + a.calls, 0)
    if (restCalls > 0 || restSpend > 0.005) {
      const restAgents = w.agents - known.length
      out.push({ key: `${w.owner}/rest`, label: known.length ? `${plural(restAgents, 'other agent')}` : plural(w.agents, 'agent'), spend: restSpend, calls: restCalls, kind: 'agent' })
    }
    out.push({ key: `${w.owner}/own`, label: 'Own calls', spend: w.ownSpend, calls: w.ownCalls, kind: 'own' })
  }
  return out
})
const agentOwners = ref<Map<string, string>>(new Map())

// The providers' "All" line is summed from the rows above it. Owners get no total line: an owner total
// would differ from the headline spend by rounding, and people with no agents are not in the table.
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
  ? `The status filter shows ${filters.value.status} calls only.`
  : 'No call failed in this range.'))
const allFailedLink = computed(() => ({ path: '/logs', query: { ...logsQuery.value, status: 'failed' } }))
const providerLink = (provider: string) => ({ path: '/logs', query: { ...logsQuery.value, provider } })
const now = Date.now()
/** The gateway charts by hour up to two days (reports.ts), by day after that. */
const perLabel = computed(() => (span.value.to - span.value.from <= 2 * 86_400_000 ? 'hour' : 'day'))
</script>

<template>
  <GwShell>
    <div class="title-row">
      <div>
        <h1>Overview</h1>
        <p class="sub">{{ rangeText(filters) }}</p>
      </div>
      <RouterLink class="card-link" :to="{ path: '/logs', query: logsQuery }">View these calls</RouterLink>
    </div>

    <GwFilters>
      <div class="segmented" role="group" aria-label="Rank the lists by">
        <button type="button" value="spend" :aria-pressed="by === 'spend'" @click="onBy">By spend</button>
        <button type="button" value="calls" :aria-pressed="by === 'calls'" @click="onBy">By calls</button>
      </div>
    </GwFilters>

    <p v-if="error && data" class="stale" role="alert">
      <span class="mark" aria-hidden="true" />Could not refresh: {{ error.message }} The numbers below are from {{ shortTime(loadedAt, now) }}.
      <button type="button" class="card-link" @click="onRetry">Retry</button>
    </p>
    <div v-if="error && !data" class="panel load-error" role="alert">
      <p><span class="mark" aria-hidden="true" />{{ error.message }} <span class="muted">{{ error.fix }}</span></p>
      <button type="button" class="card-link" @click="onRetry">Retry</button>
    </div>

    <template v-else>
      <div class="grid first">
        <section class="headline" aria-label="Totals" :aria-busy="loading && !data ? true : undefined">
          <div class="lead">
            <span class="label">Spend</span>
            <span v-if="t" class="money">{{ money(t.spend) }}</span>
            <span v-else class="skeleton money-bar" />
            <span v-if="data && data.ruleChecks.spend > 0" class="note">
              {{ money(data.totals.spendWithoutRuleChecks) }} on calls, {{ money(data.ruleChecks.spend) }} on {{ plural(data.ruleChecks.calls, 'rule check') }}
            </span>
            <p class="finding" aria-live="polite">{{ finding }}</p>
          </div>
          <div class="figs">
            <div class="fig">
              <span class="label">Calls</span>
              <span v-if="t" class="value num">{{ count(t.calls) }}</span><span v-else class="skeleton value-bar" />
              <span v-if="t" class="note">{{ count(t.rejected) }} rejected</span>
            </div>
            <div class="fig">
              <span class="label">Error rate</span>
              <span v-if="t" class="value num">{{ pct(errorRate) }}</span><span v-else class="skeleton value-bar" />
              <span v-if="t" class="note">{{ count(failedCount) }} failed</span>
            </div>
            <div class="fig">
              <span class="label">Fallback rate</span>
              <span v-if="t" class="value num">{{ pct(fallbackRate) }}</span><span v-else class="skeleton value-bar" />
              <span v-if="t" class="note">{{ count(t.fallbacks) }} fell back</span>
            </div>
          </div>
        </section>

        <section class="panel chart-panel">
          <header>
            <h2>Spend per {{ perLabel }}</h2>
            <ul v-if="data && chosen" class="legend" aria-label="Key">
              <li><span class="key sel" aria-hidden="true" />{{ chosen ?? 'No namespace' }}</li>
              <li><span class="key rest" aria-hidden="true" />Other namespaces</li>
            </ul>
          </header>
          <div v-if="loading && !data" class="skeleton chart-bar" />
          <SpendChart v-else :series="data?.series ?? []" :from="span.from" :to="span.to" :selected="chosen" />
        </section>
      </div>

      <h2 class="visually-hidden">Who spent it</h2>
      <div class="grid lists">
        <RankList title="Namespaces" :rows="namespaceRows" :by="by" :loading="loading && !data" selectable :selected="chosen" @select="onChoose" />
        <RankList title="Actors" :rows="actorRows" :by="by" :loading="loading && !data" />
        <RankList title="Models" :rows="modelRows" :by="by" :loading="loading && !data" />
      </div>

      <div class="grid third">
        <section class="panel failed">
          <header>
            <h2>Recent failed calls</h2>
            <RouterLink v-if="failures && failures.length" class="card-link" :to="allFailedLink">View all</RouterLink>
          </header>
          <div v-if="failuresError" class="inline-error" role="alert">
            <p>{{ failuresError.message }}</p>
            <button type="button" class="card-link" @click="onRetry">Retry</button>
          </div>
          <div v-else-if="failures === null" class="rows"><div v-for="i in 3" :key="i" class="row"><span class="skeleton name-bar" /></div></div>
          <p v-else-if="failures.length === 0" class="empty">{{ failuresEmpty }}</p>
          <ol v-else class="fail-list">
            <li v-for="f in failures" :key="f.id">
              <RouterLink class="fail" :to="failedLink(f)">
                <span class="line1"><span class="ns">{{ f.namespace ?? DASH }}</span><span class="when num">{{ shortTime(f.time, now) }}</span></span>
                <GwAttemptTrail :attempts="f.attempts" compact />
              </RouterLink>
            </li>
          </ol>
        </section>

        <section class="panel providers">
          <header><h2>Errors and fallbacks by provider</h2></header>
          <div v-if="loading && !data" class="rows">
            <div v-for="i in 2" :key="i" class="row"><span class="skeleton name-bar" /></div>
          </div>
          <p v-else-if="!data || data.providers.length === 0" class="empty">No provider was called in this range.</p>
          <table v-else>
            <caption class="visually-hidden">Errors and fallbacks by provider</caption>
            <thead>
              <tr><th scope="col">Provider</th><th scope="col" class="n">Calls</th><th scope="col" class="n">Failed attempts</th><th scope="col" class="n">Fallbacks</th></tr>
            </thead>
            <tbody>
              <tr v-for="p in data.providers" :key="p.provider">
                <td><RouterLink class="plain-link" :to="providerLink(p.provider)">{{ p.provider }}</RouterLink></td>
                <td class="n num">{{ count(p.calls) }}<span class="sub">{{ pct(p.errorRate) }} errors</span></td>
                <td class="n num">{{ count(p.failedAttempts) }}<span class="sub">{{ pct(p.attemptFailureRate) }}</span></td>
                <td class="n num">{{ count(p.fallbacks) }}<span class="sub">{{ pct(p.fallbackRate) }}</span></td>
              </tr>
            </tbody>
            <tfoot v-if="data.providers.length > 1">
              <tr>
                <th scope="row">All</th>
                <td class="n num">{{ count(providerTotals.calls) }}</td>
                <td class="n num">{{ count(providerTotals.failedAttempts) }}</td>
                <td class="n num">{{ count(providerTotals.fallbacks) }}</td>
              </tr>
            </tfoot>
          </table>
          <p v-if="data && data.providers.length" class="meta note-under">
            A failed attempt is a model that answered with an error or not at all.
            <template v-if="data?.attemptsSampled">Counted over the newest 50,000 calls.</template>
          </p>
        </section>

        <section class="panel owners">
          <header><h2>Agent spend by owner</h2></header>
          <div v-if="loading && !data" class="rows"><div v-for="i in 2" :key="i" class="row"><span class="skeleton name-bar" /></div></div>
          <p v-else-if="ownerLines.length === 0" class="empty">No agent made a call in this range.</p>
          <table v-else>
            <caption class="visually-hidden">Agent spend by owner: each owner, their agents, and their own calls</caption>
            <thead><tr><th scope="col">Owner and agents</th><th scope="col" class="n">Spend</th></tr></thead>
            <tbody>
              <tr v-for="l in ownerLines" :key="l.key" :class="l.kind">
                <th v-if="l.kind === 'owner'" scope="row">{{ l.label }}</th>
                <td v-else class="child">{{ l.label }}</td>
                <td class="n num">{{ money(l.spend) }}<span class="calls">{{ plural(l.calls, 'call') }}</span></td>
              </tr>
            </tbody>
          </table>
        </section>
      </div>

      <div class="grid local">
        <section class="panel local-panel">
          <header>
            <h2>Local agent use</h2>
            <span class="meta">Reported by each machine</span>
          </header>
          <div v-if="loading && !data" class="rows"><div v-for="i in 3" :key="i" class="row"><span class="skeleton name-bar" /></div></div>
          <p v-else-if="localLines.length === 0" class="empty">No machine reported local agent use in this range.</p>
          <table v-else>
            <caption class="visually-hidden">Local agent use by person, tool and model, as reported by each machine</caption>
            <thead>
              <tr><th scope="col">Person</th><th scope="col" class="wide">Tool</th><th scope="col" class="wide">Model</th><th scope="col" class="n wide">Tokens in / out</th><th scope="col" class="n">Reported cost</th></tr>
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
        <aside class="local-note" aria-label="About local agent use">
          <p class="local-figure" v-if="localLines.length">
            <span class="label">{{ localAll ? 'Reported in this range' : `Top ${LOCAL_USAGE_LINES} lines` }}</span>
            <span class="value num">{{ money(localTotal) }}</span>
          </p>
          <p>Reported by each machine. Not measured by the gateway. Not counted in spend, caps, or alerts.</p>
          <p class="muted">An engineer sends it with <code>gw usage import</code>, which reads the local logs of coding agents such as Claude Code and Codex and sends one line per day, tool and model.</p>
        </aside>
      </div>
    </template>
  </GwShell>
</template>

<style scoped>
.title-row { margin-bottom: 16px; }
.title-row .card-link { flex: none; }
.stale { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; margin-top: 12px; color: var(--muted); }
.load-error { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 16px; margin-top: 16px; }
.mark { display: inline-block; width: 8px; height: 8px; margin-right: 8px; border-radius: 50%; background: var(--negative); vertical-align: 1px; }

/* first row: the totals (4 columns, on the ground, as type) beside the chart (8 columns) */
.grid.first { margin-top: 20px; }
.headline { grid-column: span 4; display: flex; flex-direction: column; justify-content: space-between; gap: 24px; padding: 8px 24px 8px 0; }
.lead, .fig { display: grid; gap: 2px; align-content: start; }
.figs { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; }
.label { color: var(--muted); }
.money { font-size: var(--fs-kpi); line-height: 38px; font-weight: 700; letter-spacing: -0.01em; font-variant-numeric: tabular-nums; }
.value { font-size: 20px; line-height: 28px; }
.note { color: var(--muted); font-size: var(--fs-small); line-height: 16px; }
.finding { margin-top: 12px; max-width: 42ch; }
.money-bar { display: block; width: 160px; height: 38px; }
.value-bar { display: block; width: 72px; height: 28px; }
.chart-panel { grid-column: span 8; }
.chart-panel > header { flex-wrap: wrap; row-gap: 4px; }
.chart-panel h2 { white-space: nowrap; }
.legend { display: flex; flex-wrap: wrap; gap: 4px 16px; color: var(--muted); font-size: var(--fs-small); }
.legend li { display: inline-flex; align-items: center; gap: 6px; }
.key { width: 8px; height: 8px; border-radius: 2px; }
.key.sel { background: var(--data); }
.key.rest { background: var(--chart-muted); }
.chart-bar { height: 200px; }

.grid.lists, .grid.third { margin-top: var(--gap); }
.grid.local { margin-top: 32px; align-items: start; }
.local-panel { grid-column: span 8; }
.local-panel th:not(.n), .local-panel td:not(.n) { padding-left: 0; }
.local-note { grid-column: span 4; display: grid; gap: 12px; padding: 8px 0 0 12px; }
.local-figure { display: grid; gap: 2px; }
.local-note code { font-family: var(--font-mono); font-size: 13px; }
.local-panel .sub.phone { display: none; }
@media (max-width: 640px) {
  /* a phone keeps the person and the cost; the tool and model move under the person */
  .local-panel .wide { display: none; }
  .local-panel .sub.phone { display: block; }
}
.grid.lists > *, .grid.third > * { grid-column: span 4; }
.providers, .owners, .failed { display: flex; flex-direction: column; }
.note-under { padding-top: 12px; }
tfoot th, tfoot td { padding-top: 10px; padding-bottom: 0; border-top: 1px solid var(--border); border-bottom: 0; font-weight: 500; }
tfoot th { text-align: left; font-size: var(--fs-body); color: var(--text); }
.fail :deep(.trail) { font-size: var(--fs-small); }
.fail :deep(.trail li + li::before) { width: 10px; margin: 0 6px; }
.providers td, .owners td, .providers th, .owners th { padding-left: 0; padding-right: 0; }
.owners tbody th { font-size: var(--fs-body); color: var(--text); font-weight: 500; text-align: left; height: auto; }
.owners tr.owner:not(:first-child) th, .owners tr.owner:not(:first-child) td { border-top: 1px solid var(--border); }
.owners tbody td, .owners tbody th { border-bottom: 0; padding-top: 5px; padding-bottom: 5px; }
.owners tr.owner th, .owners tr.owner td { padding-top: 10px; }
.owners .child { padding-left: 16px; color: var(--muted); }
.owners .calls { display: inline-block; min-width: 76px; margin-left: 12px; color: var(--muted); font-size: var(--fs-small); }
.providers td + td, .owners td + td, .providers th + th, .owners th + th { padding-left: 12px; }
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
  .headline { flex-direction: row; flex-wrap: wrap; align-items: flex-end; padding: 0 0 8px; }
  .grid.lists > *, .grid.third > *, .local-panel, .local-note { grid-column: 1 / -1; }
  .local-note { padding-left: 0; }
}
@media (max-width: 480px) {
  .headline { flex-direction: column; align-items: stretch; gap: 16px; }
}
</style>
