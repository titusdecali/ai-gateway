<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { api, ApiError } from '../api'
import GwButton from '../components/GwButton.vue'
import GwFilters from '../components/GwFilters.vue'
import GwShell from '../components/GwShell.vue'
import GwTable, { type GwColumn } from '../components/GwTable.vue'
import { apiQuery, csvHref, fromQuery, hasScope, rangeText, toQuery } from '../filters'
import { count, DASH, duration, money, plural } from '../format'
import { t } from '../i18n'
import { actorName, loadPeople, matchedCalls, shownError, type LogListRow, type Person, type LogPage, type Overview } from '../reports'
import { onShow } from '../use-load'
import LogDetail from './logs/LogDetail.vue'
import { logTime, statusMark } from './logs/log-text'

// Calls (path: /logs, unchanged). The screen's question: "What happened on this call?"
// The filter bar, a search over request ids, purposes and error codes, a "flagged only" switch,
// the table newest first, "Load more" at the end, and "Export CSV" for the same rows.
// A row opens the detail panel (logs/LogDetail.vue), with the attempt trail. The open row's id is
// in the URL as ?call=, so a link from Overview or from an alert email opens it.
// On a phone the table keeps the time and the status; the other fields move to the row's second line.

const route = useRoute()
const router = useRouter()
const filters = computed(() => fromQuery(route.query))
const openId = computed(() => (typeof route.query.call === 'string' && route.query.call ? route.query.call : null))

/** Rows per request. The gateway allows up to 200. */
const PAGE_SIZE = 50
/** Wait this long after the last key before searching, so each key press is not a request. */
const SEARCH_DELAY_MS = 300

const rows = ref<LogListRow[]>([])
const nextCursor = ref<string | null>(null)
const loading = ref(true)
const loadingMore = ref(false)
const error = ref<ApiError | null>(null)
const moreError = ref<ApiError | null>(null)
const total = ref<number | null>(null)
const people = ref<Map<string, Person>>(new Map())
const now = ref(Date.now())
let loadId = 0

/** The filters without the open row: a new row opened is not a new list. */
const listKey = computed(() => JSON.stringify(toQuery(filters.value)))

/** `quiet` is the background refresh: the rows stay on screen while it loads, and a failure keeps them. */
async function load(quiet = false) {
  const id = ++loadId
  if (!quiet) {
    loading.value = true
    error.value = null
    moreError.value = null
    total.value = null
  }
  now.value = Date.now()
  const query = apiQuery(filters.value, now.value, { logsOnly: true })
  // The total comes from the overview numbers for the same filter. It costs one more request and
  // lets the screen say how many calls match, not only how many are shown.
  void api<Overview>('/overview', { query }).then((o) => {
    if (id === loadId) total.value = matchedCalls(o, filters.value.namespace ?? filters.value.namespaceExact)
  }).catch(() => { /* the count is a nicety; the list says what failed */ })
  try {
    const page = await api<LogPage>('/logs', { query: { ...query, limit: PAGE_SIZE } })
    if (id !== loadId) return
    rows.value = page.rows
    nextCursor.value = page.nextCursor
    error.value = null
  } catch (e) {
    if (id !== loadId || quiet) return
    rows.value = []
    nextCursor.value = null
    error.value = shownError(e)
  } finally {
    if (id === loadId) loading.value = false
  }
}

async function onLoadMore() {
  if (!nextCursor.value) return
  const id = loadId
  loadingMore.value = true
  moreError.value = null
  try {
    const query = apiQuery(filters.value, now.value, { logsOnly: true })
    const page = await api<LogPage>('/logs', { query: { ...query, limit: PAGE_SIZE, cursor: nextCursor.value } })
    if (id !== loadId) return
    rows.value = [...rows.value, ...page.rows]
    nextCursor.value = page.nextCursor
  } catch (e) {
    if (id === loadId) moreError.value = shownError(e)
  } finally {
    loadingMore.value = false
  }
}

watch(listKey, () => load(), { immediate: true })
onMounted(async () => {
  people.value = await loadPeople()
})
// Coming back to the page reloads the newest rows quietly, but only while one page is loaded: a
// person who loaded more is reading further down, and a refresh would cut the list back.
onShow(() => {}, () => {
  if (!loading.value && !loadingMore.value && rows.value.length <= PAGE_SIZE) void load(true)
})

function onRetry() {
  void load()
}

// ---- search and the flagged switch write the URL ----
const search = ref(filters.value.q ?? '')
let searchTimer: ReturnType<typeof setTimeout> | undefined
watch(() => filters.value.q, (q) => { if ((q ?? '') !== search.value.trim()) search.value = q ?? '' })

function writeQuery(change: Record<string, string | undefined>) {
  const next: Record<string, string> = { ...toQuery(filters.value) }
  for (const [k, v] of Object.entries(change)) {
    if (v === undefined || v === '') delete next[k]
    else next[k] = v
  }
  if (openId.value) next.call = openId.value
  void router.replace({ query: next })
}

function onSearchInput(e: Event) {
  search.value = (e.target as HTMLInputElement).value
  clearTimeout(searchTimer)
  searchTimer = setTimeout(() => writeQuery({ q: search.value.trim() }), SEARCH_DELAY_MS)
}

function onFlagged(e: Event) {
  writeQuery({ flagged: (e.target as HTMLInputElement).checked ? '1' : undefined })
}

onBeforeUnmount(() => clearTimeout(searchTimer))

function onClearFilters() {
  const f = filters.value
  void router.replace({ query: toQuery({ range: f.range, from: f.from, to: f.to, flagged: false }) })
}

// ---- the open row ----
function onSelect(row: LogListRow) {
  void router.replace({ query: { ...route.query, call: row.id } })
}

function onClose() {
  const next = { ...route.query }
  delete next.call
  void router.replace({ query: next })
}

const exportHref = computed(() => csvHref(filters.value, now.value))

// ---- the table ----
const name = (id: string | null) => actorName(id, people.value)

function actorText(r: LogListRow): string {
  return name(r.actor_id) ?? DASH
}

function ownerText(r: LogListRow): string | null {
  const owner = name(r.owner_id)
  return owner ? t('owned by {owner}', { owner }) : null
}

function tokensText(r: LogListRow): string {
  return r.input_tokens || r.output_tokens ? `${count(r.input_tokens)} / ${count(r.output_tokens)}` : '0'
}

const columns = computed<GwColumn<LogListRow>[]>(() => [
  { key: 'time', label: 'Time', phone: 'main', format: (r) => logTime(r.time, now.value) },
  { key: 'namespace', label: 'App', format: (r) => r.namespace ?? DASH },
  { key: 'actor_id', label: 'Who called', format: (r) => actorText(r), hint: "A person or an app's access key." },
  { key: 'model', label: 'Model', format: (r) => r.model ?? DASH },
  { key: 'status', label: 'Status', phone: 'main', format: (r) => statusMark(r).text },
  { key: 'tokens', label: 'Tokens in / out', numeric: true, format: tokensText, hint: 'Tokens are units of text a model reads and writes. They are not the access keys on the Access page.' },
  { key: 'cost_usd', label: 'Cost', numeric: true, format: (r) => money(r.cost_usd) },
  { key: 'latency_ms', label: 'Response time', numeric: true, format: (r) => duration(r.latency_ms) },
])

/** A phone row's second line: where, who and which model, then what it cost and how long it took. */
function phoneLine(r: LogListRow): string[] {
  const model = r.model ? r.model.slice(r.model.indexOf('/') + 1) : t('no model')
  return [r.namespace ?? DASH, actorText(r), model, money(r.cost_usd), duration(r.latency_ms)]
}

const countText = computed(() => {
  if (loading.value) return ''
  const shown = rows.value.length
  if (total.value === null) return t('{n} shown, newest first', { n: count(shown) })
  return shown >= total.value ? plural(total.value, 'call') : t('{n} of {total} calls, newest first', { n: count(shown), total: count(total.value) })
})

const emptyText = computed(() => {
  const range = rangeText(filters.value).toLowerCase()
  return hasScope(filters.value)
    ? t('No calls in {range} match these filters. Clear a filter or widen the time range.', { range })
    : t('No calls in {range}. Calls show here as soon as an app you connected makes one.', { range })
})
</script>

<template>
  <GwShell>
    <div class="title-row">
      <div>
        <div class="kicker">AI Gateway · {{ t('Watch') }}</div>
        <h1 class="page-title">{{ t('Calls') }}</h1>
        <p class="sub" aria-live="polite">{{ t('{range}. Open a call to see its tries, rule hits and metadata.', { range: rangeText(filters) }) }}</p>
      </div>
      <a class="btn outline export" :href="exportHref" download>{{ t('Export CSV') }}</a>
    </div>

    <GwFilters />

    <div class="toolbar">
      <label class="search">
        <span class="visually-hidden">{{ t('Search request ids, purposes and error codes') }}</span>
        <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.5" /><path d="M10.5 10.5 14 14" /></svg>
        <input class="input" type="search" :value="search" :placeholder="t('Request id, purpose or error code')" maxlength="100" @input="onSearchInput" />
      </label>
      <label class="flagged">
        <input class="switch" type="checkbox" :checked="filters.flagged" @change="onFlagged" />
        {{ t('Flagged by a rule') }}
      </label>
      <span class="count num" aria-live="polite">{{ countText }}</span>
    </div>

    <GwTable
      :columns="columns"
      :rows="rows"
      :loading="loading"
      :error="error"
      :empty-text="emptyText"
      :caption="t('Calls, newest first')"
      selectable
      :selected-key="openId"
      :loading-rows="10"
      :phone-sub="phoneLine"
      @select="onSelect"
      @retry="onRetry"
    >
      <template #cell-time="{ row }"><span class="num time">{{ logTime(row.time, now) }}</span></template>
      <template #cell-actor_id="{ row }">
        <span>{{ actorText(row) }}</span>
        <span v-if="ownerText(row)" class="sub">{{ ownerText(row) }}</span>
      </template>
      <template #cell-model="{ row }">
        <span :class="{ dash: !row.model }">{{ row.model ?? DASH }}</span>
        <span v-if="row.attempt_count > 1" class="sub">{{ plural(row.attempt_count, 'try', 'tries') }}</span>
      </template>
      <template #cell-status="{ row }">
        <span v-if="statusMark(row).tone !== 'none'" class="pill" :class="statusMark(row).tone === 'neutral' ? null : statusMark(row).tone">{{ statusMark(row).text }}</span>
      </template>
      <template #empty>
        <GwButton v-if="hasScope(filters)" variant="outline" @click="onClearFilters">{{ t('Clear filters') }}</GwButton>
      </template>
    </GwTable>

    <div v-if="!loading && !error && rows.length" class="foot">
      <p v-if="moreError" class="more-error" role="alert">{{ moreError.message }} {{ moreError.fix }}</p>
      <GwButton v-if="nextCursor" variant="outline" :busy="loadingMore" @click="onLoadMore">{{ t('Load {n} more', { n: PAGE_SIZE }) }}</GwButton>
      <p v-else class="muted">{{ t('That is every call in this view.') }}</p>
      <a class="card-link export-foot" :href="exportHref" download>{{ t('Export CSV') }}</a>
    </div>

    <LogDetail :id="openId" :people="people" @close="onClose" />
  </GwShell>
</template>

<style scoped>
.title-row { margin-bottom: 16px; }
.export { flex: none; }
.toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 12px 20px; margin: 16px 0 8px; }
.search { position: relative; width: 320px; }
.search svg { position: absolute; left: 12px; top: 50%; width: 14px; height: 14px; transform: translateY(-50%); fill: none; stroke: var(--muted); stroke-width: 1.5; stroke-linecap: round; }
.search .input { height: 36px; padding-left: 34px; }
.flagged { display: inline-flex; align-items: center; gap: 8px; cursor: pointer; }
.count { margin-left: auto; color: var(--muted); }
.time { white-space: nowrap; }
.dash { color: var(--muted); }
.foot { display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 20px 0 8px; }
.more-error { color: var(--negative); }
/* on a phone the export link moves to the foot: nobody exports a spreadsheet from a phone first */
.export-foot { display: none; }
@media (max-width: 640px) {
  .search { width: 100%; }
  .count { margin-left: 0; }
  .title-row .export { display: none; }
  .export-foot { display: inline-flex; }
}
</style>
