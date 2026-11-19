<script setup lang="ts">
import { t } from '../../i18n'
import { computed, onMounted, ref } from 'vue'
import { api, ApiError, type CatalogModel, type ProviderKey, type SyncReport, type SyncSettings } from '../../api'
import GwButton from '../../components/GwButton.vue'
import GwEmpty from '../../components/GwEmpty.vue'
import { count, perMillion, plural } from '../../format'
import { providerName } from '../../setup-state'

// Step 3: ask each provider with a key for its model list, then approve at least one model.
// New models wait as "pending" until an admin approves them, unless auto-approve is on for the provider.
const props = defineProps<{ keys: ProviderKey[]; models: CatalogModel[] }>()
const emit = defineEmits<{ changed: [] }>()

// A real provider lists hundreds of models. Show a few at a time; the search finds the rest.
const ROWS_SHOWN = 8

const report = ref<SyncReport | null>(null)
const settings = ref<SyncSettings | null>(null)
const syncing = ref(false)
const syncError = ref<ApiError | null>(null)
const query = ref('')
const shown = ref(ROWS_SHOWN)
const working = ref<string | null>(null)
const rowError = ref<{ id: string; error: ApiError } | null>(null)
const autoError = ref<ApiError | null>(null)

const keyProviders = computed(() => [...new Set(props.keys.filter((k) => k.status !== 'retired').map((k) => k.provider))])
const listed = computed(() => props.models.filter((m) => m.status !== 'retired' && keyProviders.value.includes(m.provider)))
const approved = computed(() => listed.value.filter((m) => m.status === 'active').length)
const matching = computed(() => {
  const q = query.value.trim().toLowerCase()
  return q ? listed.value.filter((m) => m.id.toLowerCase().includes(q)) : listed.value
})
const visible = computed(() => matching.value.slice(0, shown.value))
const pendingShown = computed(() => visible.value.filter((m) => m.status === 'pending'))
const bulkBusy = ref(false)
const lastReport = computed(() => report.value ?? settings.value?.lastSync ?? null)

function reportLine(provider: string): string {
  const r = lastReport.value?.providers[provider]
  if (!r) return t('Not synced yet.')
  if (!r.ok) return t('The sync failed: {reason}.', { reason: r.error ?? t('no reason given') })
  const found = listed.value.filter((m) => m.provider === provider).length
  return t('{models} listed. This sync added {added}, updated {updated} and retired {retired}.', { models: plural(found, 'model'), added: count(r.added), updated: count(r.updated), retired: count(r.retired) })
}

async function loadSettings() {
  try {
    settings.value = await api<SyncSettings>('/sync')
  } catch (e) {
    if (e instanceof ApiError) syncError.value = e
  }
}

async function onSync() {
  syncing.value = true
  syncError.value = null
  try {
    report.value = await api<SyncReport>('/sync', { method: 'POST' })
    emit('changed')
  } catch (e) {
    if (e instanceof ApiError) syncError.value = e
  } finally {
    syncing.value = false
  }
}

async function setStatus(m: CatalogModel, status: 'active' | 'pending') {
  working.value = m.id
  rowError.value = null
  try {
    await api(`/models/${m.id.split('/').map(encodeURIComponent).join('/')}/status`, { body: { status } })
    emit('changed')
  } catch (e) {
    if (e instanceof ApiError) rowError.value = { id: m.id, error: e }
  } finally {
    working.value = null
  }
}

function onApprove(m: CatalogModel) {
  void setStatus(m, 'active')
}

function onUnapprove(m: CatalogModel) {
  void setStatus(m, 'pending')
}

async function onAutoApprove(provider: string, e: Event) {
  const enabled = (e.target as HTMLInputElement).checked
  autoError.value = null
  try {
    await api('/sync/auto-approve', { method: 'PUT', body: { provider, enabled } })
    if (settings.value) settings.value.autoApprove = { ...settings.value.autoApprove, [provider]: enabled }
  } catch (err) {
    if (err instanceof ApiError) autoError.value = err
    ;(e.target as HTMLInputElement).checked = !enabled
  }
}

// The one primary of this step: approve the pending models in view. Search first to narrow them.
async function onApproveShown() {
  bulkBusy.value = true
  rowError.value = null
  try {
    for (const m of pendingShown.value) {
      await api(`/models/${m.id.split('/').map(encodeURIComponent).join('/')}/status`, { body: { status: 'active' } })
    }
  } catch (e) {
    if (e instanceof ApiError) rowError.value = { id: '', error: e }
  } finally {
    bulkBusy.value = false
    emit('changed')
  }
}

function onShowMore() {
  shown.value += ROWS_SHOWN
}

function onSearch() {
  shown.value = ROWS_SHOWN
}

onMounted(loadSettings)
</script>

<template>
  <div class="step-form wide">
    <div class="sync-row">
      <div class="sync-text">
        <p v-for="p in keyProviders" :key="p"><strong>{{ providerName(p) }}</strong> <span class="muted">{{ reportLine(p) }}</span></p>
      </div>
      <GwButton :variant="listed.length === 0 ? 'primary' : 'outline'" :busy="syncing" @click="onSync">{{ syncing ? t('Syncing') : t('Sync now') }}</GwButton>
    </div>
    <p v-if="syncError" class="form-error" role="alert">{{ syncError.message }} <span>{{ syncError.fix }}</span></p>

    <template v-if="listed.length > 0">
      <div class="list-head">
        <p aria-live="polite" class="num">{{ t('{approved} of {total} approved.', { approved: count(approved), total: count(listed.length) }) }} {{ t('Calls can use approved models only.') }}</p>
        <div class="list-tools">
          <label class="search">
            <span class="visually-hidden">{{ t('Search models') }}</span>
            <input v-model="query" class="input" type="search" :placeholder="t('Search models')" autocomplete="off" @input="onSearch">
          </label>
          <GwButton v-if="pendingShown.length > 0" variant="primary" :busy="bulkBusy" @click="onApproveShown">
            {{ pendingShown.length === 1 ? t('Approve the 1 shown') : t('Approve the {n} shown', { n: count(pendingShown.length) }) }}
          </GwButton>
        </div>
      </div>
      <p v-if="rowError && rowError.id === ''" class="form-error" role="alert">{{ rowError.error.message }} <span>{{ rowError.error.fix }}</span></p>
      <ul class="models">
        <li v-for="m in visible" :key="m.id" class="model">
          <div class="model-id">
            <span class="mono">{{ m.id }}</span>
            <span class="price num">{{ t('in {input} · out {output}', { input: perMillion(m.inputPrice), output: perMillion(m.outputPrice) }) }}</span>
            <span v-if="rowError?.id === m.id" class="form-error" role="alert">{{ rowError.error.message }}</span>
          </div>
          <span v-if="m.status === 'active'" class="pill pos">{{ t('Approved') }}</span>
          <GwButton v-if="m.status === 'active'" variant="ghost" :busy="working === m.id" @click="onUnapprove(m)">{{ t('Undo') }}</GwButton>
          <GwButton v-else variant="outline" :busy="working === m.id" :disabled="bulkBusy" @click="onApprove(m)">{{ t('Approve') }}</GwButton>
        </li>
        <li v-if="matching.length === 0"><GwEmpty :text="t('No model matches “{query}”.', { query: query.trim() })" /></li>
      </ul>
      <button v-if="matching.length > visible.length" type="button" class="card-link" @click="onShowMore">
        {{ t('Show {n} more of {rest}', { n: Math.min(ROWS_SHOWN, matching.length - visible.length), rest: count(matching.length - visible.length) }) }}
      </button>

      <div class="auto">
        <label v-for="p in keyProviders" :key="p" class="switch-row">
          <input
            type="checkbox" class="switch" :checked="settings?.autoApprove[p] === true"
            @change="onAutoApprove(p, $event)"
          >
          <span>{{ t('Turn on auto-approve for {provider}.', { provider: providerName(p) }) }} <span class="muted">{{ t('Models that later syncs find are approved on their own when they have a price.') }}</span></span>
        </label>
        <p v-if="autoError" class="form-error" role="alert">{{ autoError.message }} <span>{{ autoError.fix }}</span></p>
      </div>
    </template>
  </div>
</template>

<style scoped>
.sync-row { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; }
.sync-text { display: grid; gap: 4px; }
.list-head { display: grid; gap: 12px; }
.list-tools { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.search { width: min(240px, 100%); }
.search .input { height: var(--control-height); }
.models { display: grid; margin: 0; padding: 0; list-style: none; }
.model { display: flex; align-items: center; gap: 12px; min-height: 56px; padding: 8px 0; }
.model + .model { border-top: 1px solid var(--rule); }
.model-id { display: grid; flex: 1; min-width: 0; gap: 2px; }
.model-id .mono { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.price { color: var(--muted); font-size: var(--fs-small); }
.model .btn { min-width: 84px; }
.auto { display: grid; gap: 8px; padding-top: 4px; }
.switch-row { display: flex; align-items: flex-start; gap: 10px; cursor: pointer; }
.switch-row .switch { flex: none; margin: 0; }
@media (max-width: 640px) {
  .sync-row { flex-direction: column; }
  .model { flex-wrap: wrap; }
  .model-id { flex-basis: 100%; }
}
</style>
