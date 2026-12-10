<script setup lang="ts">
import { computed, ref } from 'vue'
import { api, ApiError } from '../../api'
import GwButton from '../../components/GwButton.vue'
import GwSelect, { type GwOption } from '../../components/GwSelect.vue'
import GwTable, { type GwColumn } from '../../components/GwTable.vue'
import { count, DASH, money, plural } from '../../format'
import { t } from '../../i18n'
import { filterCatalog, idParts, type CatalogRow } from '../../models-logic'
import { toast } from '../../toast'
import ModelPanel from './ModelPanel.vue'

// The catalog: every model the gateway knows, with its status, price, scores, and whether a spending
// limit blocks it. The filters live in the URL (status, provider, q), so the page title's button opens
// this tab already filtered to models not yet allowed. Counts follow the view.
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

const statusOptions = computed<GwOption[]>(() => [
  { value: '', label: t('Any status') }, { value: 'pending', label: t('Not allowed yet') }, { value: 'active', label: t('Active') }, { value: 'retired', label: t('Retired') },
])
const STATUS_LABEL: Record<string, string> = { active: 'Active', pending: 'Not allowed', retired: 'Retired' }
const statusLabel = (s: string) => t(STATUS_LABEL[s] ?? s)

const providerOptions = computed<GwOption[]>(() => [
  { value: '', label: t('Any provider') },
  ...[...new Set(props.models.map((m) => m.provider))].sort().map((p) => ({ value: p, label: p })),
])

const shown = computed(() => filterCatalog(props.models, { status: props.status, provider: props.provider, q: props.q }))
const pendingShown = computed(() => shown.value.filter((m) => m.status === 'pending'))

const columns = computed<GwColumn<CatalogRow>[]>(() => [
  { key: 'id', label: t('Model'), phone: 'main', width: '38%' },
  { key: 'status', label: t('Status'), phone: 'main' },
  { key: 'inputPrice', label: t('Input, per 1M tokens'), numeric: true, format: (r) => money(r.inputPrice) },
  { key: 'outputPrice', label: t('Output, per 1M tokens'), numeric: true, format: (r) => money(r.outputPrice) },
  { key: 'contextWindow', label: t('Context'), hint: 'How much text, in tokens, a model can read at once.', numeric: true, format: (r) => (r.contextWindow === null ? DASH : count(r.contextWindow)) },
  { key: 'quality', label: t('Quality'), numeric: true, format: (r) => `${r.quality}${mark(r.qualitySource)}` },
  { key: 'speed', label: t('Speed'), numeric: true, format: (r) => `${r.speed}${mark(r.speedSource)}` },
  { key: 'act', label: '', width: '96px' },
])

/** A small mark after a score that was not measured: set by an admin, from the feed, or estimated. */
function mark(source: string): string {
  return source === 'admin' ? t(' (you)') : source === 'feed' ? t(' (feed)') : ''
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
    toast(t('Allowed {id}.', { id: m.id }))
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
    toast(t('Allowed {models}.', { models: plural(done, 'model') }))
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
  ? t('The model list is empty. Add a provider key under Access, then sync on the Sync tab.')
  : props.status === 'pending' ? t('No model is waiting to be allowed.') : t('No model matches these filters.')))
const panelOpen = computed(() => open.value !== null)
const current = computed(() => (open.value ? props.models.find((m) => m.id === open.value!.id) ?? open.value : null))

/** The phone row's second line: provider, prices, quality and how much text the model reads at once. */
function catalogSub(r: CatalogRow): string[] {
  const out = [r.provider, t('{price} in, per 1M tokens', { price: money(r.inputPrice) }), t('{price} out, per 1M tokens', { price: money(r.outputPrice) }), t('Quality {quality}', { quality: r.quality })]
  if (r.contextWindow !== null) out.push(t('Reads up to {n} tokens', { n: count(r.contextWindow) }))
  return out
}
</script>

<template>
  <section :aria-label="t('Model list')">
    <div class="tools">
      <div class="tool-field">
        <label id="cat-status">{{ t('Status') }}</label>
        <GwSelect :model-value="status" :options="statusOptions" aria-labelledby="cat-status" @update:model-value="onStatus" />
      </div>
      <div class="tool-field">
        <label id="cat-provider">{{ t('Provider') }}</label>
        <GwSelect :model-value="provider" :options="providerOptions" aria-labelledby="cat-provider" @update:model-value="onProvider" />
      </div>
      <div class="tool-field grow">
        <label for="cat-q">{{ t('Search') }}</label>
        <input id="cat-q" class="input" type="search" autocomplete="off" :placeholder="t('A model name')" :value="q" @input="onSearch">
      </div>
    </div>

    <div class="count-row">
      <p class="muted" role="status" aria-live="polite">
        <template v-if="loading">{{ t('Loading the model list.') }}</template>
        <template v-else-if="hasFilter">{{ t('{models} in this view of {total}.', { models: plural(shown.length, 'model'), total: models.length }) }}</template>
        <template v-else>{{ plural(shown.length, 'model') }}.</template>
      </p>
      <div class="count-actions">
        <GwButton v-if="hasFilter" variant="ghost" @click="onClearFilters">{{ t('Clear filters') }}</GwButton>
        <GwButton v-if="isAdmin && status === 'pending' && pendingShown.length > 1" variant="primary" :busy="bulkBusy" @click="onApproveShown">
          {{ t('Allow these {n}', { n: pendingShown.length }) }}
        </GwButton>
      </div>
    </div>

    <p v-if="actionError" class="form-error" role="alert">{{ actionError.message }} <span class="fix">{{ actionError.fix }}</span></p>

    <GwTable
      :columns="columns" :rows="shown" :loading="loading" :error="error" :caption="t('Models in the model list')" selectable
      :empty-text="emptyText" :loading-rows="8"
      :phone-sub="catalogSub"
      @select="onSelect" @retry="onRetry"
    >
      <template #cell-id="{ row }">
        <span class="model-id"><span class="mono"><template v-for="part in idParts(row.id)" :key="part">{{ part }}<wbr></template></span></span>
        <span v-if="row.blockedByCap" class="pill warn capped">{{ t('Blocked by a spending limit') }}</span>
      </template>
      <template #cell-status="{ row }">
        <span class="pill" :class="{ pos: row.status === 'active', warn: row.status === 'pending' }">{{ statusLabel(row.status) }}</span>
      </template>
      <template #cell-act="{ row }">
        <GwButton v-if="isAdmin && row.status === 'pending'" variant="outline" class="row-btn" :busy="busyId === row.id" @click.stop="onApprove(row)">{{ t('Allow') }}</GwButton>
        <span v-else aria-hidden="true" />
      </template>
    </GwTable>
    <p v-if="shown.length" class="muted foot-note">
      {{ t('Quality and speed are scored 0 to 100. (feed) means a public benchmark scored it, (you) means you typed the number by hand, no mark means the gateway estimated it from the price.') }}
      {{ t('Prices are per 1,000,000 tokens of text, roughly 750,000 words. Input is text you send, output is text the model writes back.') }}
    </p>

    <ModelPanel :model="current" :open="panelOpen" :is-admin="isAdmin" @close="onPanelClose" @saved="onSaved" />
  </section>
</template>
