<script setup lang="ts">
import { computed, ref } from 'vue'
import { api, ApiError } from '../../api'
import GwButton from '../../components/GwButton.vue'
import GwSelect, { type GwOption } from '../../components/GwSelect.vue'
import GwTable, { type GwColumn } from '../../components/GwTable.vue'
import { count, DASH, money, plural } from '../../format'
import { filterCatalog, idParts, type CatalogRow } from '../../models-logic'
import { toast } from '../../toast'
import ModelPanel from './ModelPanel.vue'

// The catalog: every model the gateway knows, with its status, price, scores, and whether a cap blocks it.
// The filters live in the URL (status, provider, q), so "Review pending" from the page title opens this
// tab already filtered. Counts follow the view.
const props = defineProps<{
  models: CatalogRow[]
  loading: boolean
  error: ApiError | null
  isAdmin: boolean
  status: string
  provider: string
  q: string
}>()
const emit = defineEmits<{ filter: [patch: { status?: string; provider?: string; q?: string }]; changed: []; retry: [] }>()

const STATUS_OPTIONS: GwOption[] = [
  { value: '', label: 'Any status' }, { value: 'pending', label: 'Pending approval' }, { value: 'active', label: 'Active' }, { value: 'retired', label: 'Retired' },
]
const STATUS_LABEL: Record<string, string> = { active: 'Active', pending: 'Pending', retired: 'Retired' }

const providerOptions = computed<GwOption[]>(() => [
  { value: '', label: 'Any provider' },
  ...[...new Set(props.models.map((m) => m.provider))].sort().map((p) => ({ value: p, label: p })),
])

const shown = computed(() => filterCatalog(props.models, { status: props.status, provider: props.provider, q: props.q }))
const pendingShown = computed(() => shown.value.filter((m) => m.status === 'pending'))

const columns: GwColumn<CatalogRow>[] = [
  { key: 'id', label: 'Model', phone: 'main', width: '38%' },
  { key: 'status', label: 'Status', phone: 'main' },
  { key: 'inputPrice', label: 'Input / 1M', numeric: true, format: (r) => money(r.inputPrice) },
  { key: 'outputPrice', label: 'Output / 1M', numeric: true, format: (r) => money(r.outputPrice) },
  { key: 'contextWindow', label: 'Context', numeric: true, format: (r) => (r.contextWindow === null ? DASH : count(r.contextWindow)) },
  { key: 'quality', label: 'Quality', numeric: true, format: (r) => `${r.quality}${mark(r.qualitySource)}` },
  { key: 'speed', label: 'Speed', numeric: true, format: (r) => `${r.speed}${mark(r.speedSource)}` },
  { key: 'act', label: '', width: '96px' },
]

/** A small mark after a score that was not measured: set by an admin, from the feed, or estimated. */
function mark(source: string): string {
  return source === 'admin' ? ' (you)' : source === 'feed' ? ' (feed)' : ''
}

const open = ref<CatalogRow | null>(null)
const busyId = ref<string | null>(null)
const bulkBusy = ref(false)
const actionError = ref<ApiError | null>(null)

function path(id: string): string { return id.split('/').map(encodeURIComponent).join('/') }

async function setStatus(m: CatalogRow, status: 'active' | 'pending') {
  await api(`/models/${path(m.id)}/status`, { body: { status } })
}

async function onApprove(m: CatalogRow) {
  busyId.value = m.id
  actionError.value = null
  try {
    await setStatus(m, 'active')
    toast(`Approved ${m.id}.`)
    emit('changed')
  } catch (e) {
    if (e instanceof ApiError) actionError.value = e
    else throw e
  } finally {
    busyId.value = null
  }
}

async function onApproveShown() {
  bulkBusy.value = true
  actionError.value = null
  let done = 0
  try {
    for (const m of pendingShown.value) { await setStatus(m, 'active'); done++ }
    toast(`Approved ${plural(done, 'model')}.`)
  } catch (e) {
    if (e instanceof ApiError) actionError.value = e
    else throw e
  } finally {
    bulkBusy.value = false
    if (done > 0) emit('changed')
  }
}

function onSelect(row: CatalogRow) { open.value = row }
function onPanelClose() { open.value = null }
function onSearch(e: Event) { emit('filter', { q: (e.target as HTMLInputElement).value }) }
function onStatus(v: string) { emit('filter', { status: v }) }
function onProvider(v: string) { emit('filter', { provider: v }) }
function onRetry() { emit('retry') }
function onSaved() { emit('changed') }
function onClearFilters() { emit('filter', { status: '', provider: '', q: '' }) }
const hasFilter = computed(() => !!(props.status || props.provider || props.q))
const emptyText = computed(() => (props.models.length === 0
  ? 'The catalog is empty. Add a provider key under Access, then sync on the Sync tab.'
  : props.status === 'pending' ? 'No model waits for approval.' : 'No model matches these filters.'))
const panelOpen = computed(() => open.value !== null)
const current = computed(() => (open.value ? props.models.find((m) => m.id === open.value!.id) ?? open.value : null))
</script>

<template>
  <section aria-label="Catalog">
    <div class="tools">
      <div class="tool-field">
        <label id="cat-status">Status</label>
        <GwSelect :model-value="status" :options="STATUS_OPTIONS" aria-labelledby="cat-status" @update:model-value="onStatus" />
      </div>
      <div class="tool-field">
        <label id="cat-provider">Provider</label>
        <GwSelect :model-value="provider" :options="providerOptions" aria-labelledby="cat-provider" @update:model-value="onProvider" />
      </div>
      <div class="tool-field grow">
        <label for="cat-q">Search</label>
        <input id="cat-q" class="input" type="search" autocomplete="off" placeholder="A model name" :value="q" @input="onSearch">
      </div>
    </div>

    <div class="count-row">
      <p class="muted" role="status" aria-live="polite">
        <template v-if="loading">Loading the catalog.</template>
        <template v-else>{{ plural(shown.length, 'model') }}<template v-if="hasFilter"> in this view of {{ models.length }}</template>.</template>
      </p>
      <div class="count-actions">
        <GwButton v-if="hasFilter" variant="ghost" @click="onClearFilters">Clear filters</GwButton>
        <GwButton v-if="isAdmin && status === 'pending' && pendingShown.length > 1" variant="primary" :busy="bulkBusy" @click="onApproveShown">
          Approve these {{ pendingShown.length }}
        </GwButton>
      </div>
    </div>

    <p v-if="actionError" class="form-error" role="alert">{{ actionError.message }} <span class="fix">{{ actionError.fix }}</span></p>

    <GwTable
      :columns="columns" :rows="shown" :loading="loading" :error="error" caption="Models in the catalog" selectable
      :empty-text="emptyText" :loading-rows="8" :phone-sub="(r: CatalogRow) => [r.provider, `${money(r.inputPrice)} in`, `${money(r.outputPrice)} out`]"
      @select="onSelect" @retry="onRetry"
    >
      <template #cell-id="{ row }">
        <span class="model-id"><span class="mono"><template v-for="part in idParts(row.id)" :key="part">{{ part }}<wbr></template></span></span>
        <span v-if="row.blockedByCap" class="pill warn capped">Capped</span>
      </template>
      <template #cell-status="{ row }">
        <span class="pill" :class="{ pos: row.status === 'active', warn: row.status === 'pending' }">{{ STATUS_LABEL[row.status] ?? row.status }}</span>
      </template>
      <template #cell-act="{ row }">
        <GwButton v-if="isAdmin && row.status === 'pending'" variant="outline" class="row-btn" :busy="busyId === row.id" @click.stop="onApprove(row)">Approve</GwButton>
        <span v-else aria-hidden="true" />
      </template>
    </GwTable>

    <ModelPanel :model="current" :open="panelOpen" :is-admin="isAdmin" @close="onPanelClose" @saved="onSaved" />
  </section>
</template>
