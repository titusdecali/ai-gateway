<script setup lang="ts">
import { computed, ref } from 'vue'
import { api, ApiError, type Page, type ProviderKey, type SyncReport } from '../../api'
import GwButton from '../../components/GwButton.vue'
import GwSelect, { type GwOption } from '../../components/GwSelect.vue'
import GwTable, { type GwColumn } from '../../components/GwTable.vue'
import { count, DASH, money, plural, shortTime } from '../../format'
import { t } from '../../i18n'
import { filterCatalog, idParts, isKeyRejected, listText, rejectedProviders, type CatalogRow } from '../../models-logic'
import { providerName } from '../../setup-state'
import { toast } from '../../toast'
import { useLoad } from '../../use-load'
import ModelPanel from './ModelPanel.vue'

// The catalog: every model the gateway knows, with its status, price, scores, and whether a spending
// limit blocks it. The filters live in the URL (status, provider, q), so the page title's button opens
// this tab already filtered to models not yet allowed. Counts follow the view.
// This tab also carries the model list's own update: the old Updates tab covered nothing else, so its
// status line, "Update now", failures, and the per-provider switch that allows a provider's new models
// by themselves now live here instead. The per-provider "new models" policy reads as one line with one
// Change link, and every rejected key folds into one warning that switches to the Provider keys tab.
const props = defineProps<{
  models: CatalogRow[]
  loading: boolean
  error: ApiError | null
  isAdmin: boolean
  status: string
  provider: string
  q: string
}>()
const emit = defineEmits<{ filter: [patch: { status?: string; provider?: string; q?: string }]; changed: []; retry: []; tab: [id: string] }>()

interface SyncAnswer { lastSync: SyncReport | null; autoApprove: Record<string, boolean> }

const sync = useLoad(() => api<SyncAnswer>('/sync'))
// An admin can list the keys, so a provider that has a key but no run yet still shows its switch.
const keys = useLoad(() => (props.isAdmin ? api<Page<ProviderKey>>('/keys', { query: { limit: 200 } }) : Promise.resolve({ items: [], nextCursor: null } as Page<ProviderKey>)))

const syncRunning = ref(false)
const syncRunError = ref<ApiError | null>(null)
const autoBusy = ref(false)
const autoError = ref<ApiError | null>(null)

const statusOptions = computed<GwOption[]>(() => [
  { value: '', label: t('Any status') }, { value: 'pending', label: t('Not allowed yet') }, { value: 'active', label: t('Allowed') }, { value: 'retired', label: t('Retired') },
])
// "Allowed" matches VOCABULARY.md ("approve / pending" shows as "allow / not allowed"), not "Active".
const STATUS_LABEL: Record<string, string> = { active: 'Allowed', pending: 'Not allowed', retired: 'Retired' }
const statusLabel = (s: string) => t(STATUS_LABEL[s] ?? s)

// Every provider the gateway knows of: one with a model, one named in the last update, or one with
// a saved key. A provider can have a key before it has any model yet, and still needs its switch.
const knownProviders = computed<string[]>(() => [...new Set([
  ...props.models.map((m) => m.provider),
  ...Object.keys(sync.data.value?.lastSync?.providers ?? {}),
  ...Object.keys(sync.data.value?.autoApprove ?? {}),
  ...(keys.data.value?.items ?? []).filter((k) => k.status !== 'retired').map((k) => k.provider),
])].sort())

const providerOptions = computed<GwOption[]>(() => [
  { value: '', label: t('Any provider') },
  ...knownProviders.value.map((p) => ({ value: p, label: p })),
])

/** The common sync failures, as one full sentence naming the provider, no colon joining the two.
 * Anything else keeps the gateway's own message, which is already written for a person to read,
 * over showing a raw HTTP code. */
function syncFailureText(provider: string, error: string | null | undefined): string {
  const name = providerName(provider)
  if (!error) return t('{provider} failed.', { provider: name })
  if (isKeyRejected(error)) return t('{provider} rejected the key.', { provider: name })
  if (error.includes('429')) return t('{provider} is too busy. Try again soon.', { provider: name })
  if (/\b5\d{2}\b/.test(error)) return t('No answer from {provider}.', { provider: name })
  return `${name}: ${error}`
}

const lastSyncTime = computed(() => sync.data.value?.lastSync?.time ?? null)
const syncedProviders = computed(() => Object.keys(sync.data.value?.lastSync?.providers ?? {}).sort())
// A rejected key has its own warning below, so this lists only the other failures (too busy, no answer).
const failedProviders = computed(() => {
  const providers = sync.data.value?.lastSync?.providers ?? {}
  return syncedProviders.value
    .filter((p) => providers[p]?.ok === false && !isKeyRejected(providers[p]?.error))
    .map((p) => ({ provider: p, error: providers[p]?.error ?? null }))
})
const rejected = computed(() => rejectedProviders(sync.data.value?.lastSync).map(providerName))
const rejectedText = computed(() => (rejected.value.length === 1
  ? t('{provider} rejected its key.', { provider: rejected.value[0]! })
  : t('{providers} rejected their keys.', { providers: listText(rejected.value) })))

const syncStatusText = computed(() => {
  if (sync.loading.value && !sync.data.value) return t('Loading the last update.')
  if (lastSyncTime.value === null) return t('The model list has not been updated yet. It updates every 6 hours by itself, or press Update now.')
  if (syncedProviders.value.length === 0) return t('The last update found no provider key. Add one on the Provider keys tab, then press Update now.')
  return t('List updated {time} from {providers}. It updates every 6 hours.', { time: shortTime(lastSyncTime.value), providers: syncedProviders.value.map(providerName).join(', ') })
})

const providerAuto = computed(() => (props.provider ? sync.data.value?.autoApprove[props.provider] === true : false))

// When no provider is filtered, the switch in the filter row is hidden. One line names every
// provider's policy instead, and its Change link opens one switch per provider. Waits for the sync
// answer, so it never states "wait for you" by guessing.
const providerAutoRows = computed(() => (sync.data.value ? knownProviders.value.map((p) => ({ provider: p, auto: sync.data.value!.autoApprove[p] === true })) : []))
const policyText = computed(() => {
  const names = (auto: boolean) => listText(providerAutoRows.value.filter((r) => r.auto === auto).map((r) => providerName(r.provider)))
  const wait = names(false)
  const auto = names(true)
  return [
    wait ? t('New models from {providers} wait for you to allow them.', { providers: wait }) : '',
    auto ? t('New models from {providers} are allowed automatically.', { providers: auto }) : '',
  ].filter(Boolean).join(' ')
})
const switchesOpen = ref(false)

async function onSyncNow() {
  syncRunning.value = true
  syncRunError.value = null
  try {
    const report = await api<SyncReport>('/sync', { method: 'POST' })
    const n = Object.keys(report.providers).length
    toast(n === 0 ? t('No provider has a usable key, so nothing was synced.') : t('Synced {providers}.', { providers: plural(n, 'provider') }))
    await sync.reload()
    emit('changed')
  } catch (e) {
    if (e instanceof ApiError) syncRunError.value = e
    else throw e
  } finally {
    syncRunning.value = false
  }
}

async function setAuto(provider: string, enabled: boolean) {
  autoBusy.value = true
  autoError.value = null
  try {
    await api('/sync/auto-approve', { method: 'PUT', body: { provider, enabled } })
  } catch (err) {
    if (err instanceof ApiError) autoError.value = err
    else throw err
  } finally {
    autoBusy.value = false
    await sync.reload()
  }
}
function onAutoToggle(e: Event) {
  if (props.provider) return setAuto(props.provider, (e.target as HTMLInputElement).checked)
}
function onAutoSwitch(provider: string, e: Event) { return setAuto(provider, (e.target as HTMLInputElement).checked) }
function onToggleSwitches() { switchesOpen.value = !switchesOpen.value }
function onSeeKeys() { emit('tab', 'keys') }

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

/** A small mark after a score that was not measured: set by an admin, from the benchmark, or estimated. */
function mark(source: string): string {
  return source === 'admin' ? t(' (you)') : source === 'feed' ? t(' (benchmark)') : ''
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
  ? t('The model list is empty. Add a provider key on the Provider keys tab, then update the list.')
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
    <p v-if="rejected.length" class="callout rejected" role="status">
      <span>{{ rejectedText }} <template v-if="!isAdmin">{{ t('Ask an admin to add a new key.') }}</template></span>
      <button v-if="isAdmin" type="button" class="card-link" @click="onSeeKeys">{{ t('See provider keys') }}</button>
    </p>
    <div class="sync-head">
      <div>
        <p class="muted" role="status" aria-live="polite">{{ syncStatusText }}</p>
        <p v-if="isAdmin && !provider && policyText" class="auto-note">
          <span class="muted">{{ policyText }}</span>
          <button type="button" class="card-link" :aria-expanded="switchesOpen" aria-controls="auto-switches" @click="onToggleSwitches">{{ switchesOpen ? t('Done') : t('Change') }}</button>
        </p>
        <div v-if="isAdmin && !provider && switchesOpen" id="auto-switches" class="auto-switches">
          <label v-for="row in providerAutoRows" :key="row.provider" class="check-line">
            <input type="checkbox" class="switch" :checked="row.auto" :disabled="autoBusy" @change="onAutoSwitch(row.provider, $event)">
            <span>{{ t('Allow new models from {provider} automatically', { provider: providerName(row.provider) }) }}</span>
          </label>
        </div>
        <p v-for="f in failedProviders" :key="f.provider" class="failed">
          <span class="muted">{{ syncFailureText(f.provider, f.error) }}</span>
        </p>
      </div>
      <GwButton v-if="isAdmin" variant="outline" :busy="syncRunning" @click="onSyncNow">{{ t('Update now') }}</GwButton>
    </div>
    <p v-if="syncRunError" class="form-error" role="alert">{{ syncRunError.message }} <span class="fix">{{ syncRunError.fix }}</span></p>

    <div class="tools">
      <div class="tool-field">
        <label id="cat-status">{{ t('Status') }}</label>
        <GwSelect :model-value="status" :options="statusOptions" aria-labelledby="cat-status" @update:model-value="onStatus" />
      </div>
      <div class="tool-field">
        <label id="cat-provider">{{ t('Provider') }}</label>
        <GwSelect :model-value="provider" :options="providerOptions" aria-labelledby="cat-provider" @update:model-value="onProvider" />
      </div>
      <div v-if="isAdmin && provider" class="tool-field">
        <label class="check-line">
          <input type="checkbox" class="switch" :checked="providerAuto" :disabled="autoBusy" @change="onAutoToggle">
          <span>{{ t('Allow new models from {provider} automatically', { provider: providerName(provider) }) }}</span>
        </label>
      </div>
      <div class="tool-field grow">
        <label for="cat-q">{{ t('Search') }}</label>
        <input id="cat-q" class="input" type="search" autocomplete="off" :placeholder="t('A model name')" :value="q" @input="onSearch">
      </div>
    </div>
    <p v-if="autoError" class="form-error" role="alert">{{ autoError.message }} <span class="fix">{{ autoError.fix }}</span></p>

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
        <span v-if="row.status === 'pending'" class="pill warn">{{ statusLabel(row.status) }}</span>
        <span v-else class="muted">{{ statusLabel(row.status) }}</span>
      </template>
      <template #cell-act="{ row }">
        <GwButton v-if="isAdmin && row.status === 'pending'" variant="outline" class="row-btn" :busy="busyId === row.id" @click.stop="onApprove(row)">{{ t('Allow') }}</GwButton>
        <span v-else aria-hidden="true" />
      </template>
    </GwTable>
    <p v-if="shown.length" class="muted foot-note">
      {{ t('Quality and speed are scored 0 to 100. (benchmark) means a public benchmark scored it, (you) means you typed the number by hand, no mark means the gateway estimated it from the price.') }}
      {{ t('Prices are per 1,000,000 tokens of text, roughly 750,000 words. Input is text you send, output is text the model writes back.') }}
    </p>

    <ModelPanel :model="current" :open="panelOpen" :is-admin="isAdmin" @close="onPanelClose" @saved="onSaved" />
  </section>
</template>
