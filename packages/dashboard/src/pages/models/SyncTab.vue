<script setup lang="ts">
import { computed, ref } from 'vue'
import { api, ApiError, type Page, type ProviderKey, type SyncReport } from '../../api'
import GwButton from '../../components/GwButton.vue'
import GwTable, { type GwColumn } from '../../components/GwTable.vue'
import { count, DASH, plural, shortTime } from '../../format'
import { providerName } from '../../setup-state'
import { toast } from '../../toast'
import { useLoad } from '../../use-load'

// Sync: the last run of the catalog sync for each provider, "Sync now", the switches that approve new
// models by themselves, and the quality score feed. Only an admin changes anything. An engineer reads it.
const props = defineProps<{ isAdmin: boolean }>()
const emit = defineEmits<{ changed: [] }>()

interface SyncAnswer { lastSync: SyncReport | null; autoApprove: Record<string, boolean>; scoreFeed: string; scoreFeedAttribution: string | null }
interface Row { provider: string; ok: boolean | null; added: number | null; updated: number | null; retired: number | null; error: string | null; auto: boolean }

const sync = useLoad(() => api<SyncAnswer>('/sync'))
// An admin can list the keys, so a provider that has a key but no run yet still shows its switch.
const keys = useLoad(() => (props.isAdmin ? api<Page<ProviderKey>>('/keys', { query: { limit: 200 } }) : Promise.resolve({ items: [], nextCursor: null } as Page<ProviderKey>)))

const running = ref(false)
const runError = ref<ApiError | null>(null)
const switchError = ref<ApiError | null>(null)
const busyProvider = ref<string | null>(null)
const feedBusy = ref(false)
const feedMessage = ref('')

const rows = computed<Row[]>(() => {
  const s = sync.data.value
  const names = new Set<string>([
    ...Object.keys(s?.lastSync?.providers ?? {}), ...Object.keys(s?.autoApprove ?? {}),
    ...(keys.data.value?.items ?? []).filter((k) => k.status !== 'retired').map((k) => k.provider),
  ])
  return [...names].sort().map((provider) => {
    const r = s?.lastSync?.providers[provider]
    return { provider, ok: r ? r.ok : null, added: r?.added ?? null, updated: r?.updated ?? null, retired: r?.retired ?? null, error: r?.error ?? null, auto: s?.autoApprove[provider] === true }
  })
})

const columns: GwColumn<Row>[] = [
  { key: 'provider', label: 'Provider', phone: 'main', width: '24%' },
  { key: 'result', label: 'Last run', phone: 'main' },
  { key: 'added', label: 'Added', numeric: true, format: (r) => (r.added === null ? DASH : count(r.added)) },
  { key: 'updated', label: 'Updated', numeric: true, format: (r) => (r.updated === null ? DASH : count(r.updated)) },
  { key: 'retired', label: 'Retired', numeric: true, format: (r) => (r.retired === null ? DASH : count(r.retired)) },
  { key: 'auto', label: 'Approve new models', width: '190px' },
]

const emptyText = computed(() => (sync.data.value?.lastSync
  ? 'The last run found no provider key to sync. Add a provider key under Access, then press Sync now.'
  : 'No provider has run yet. Add a provider key under Access, then press Sync now.'))
const lastTime = computed(() => sync.data.value?.lastSync?.time ?? null)
const feedOn = computed(() => (sync.data.value?.scoreFeed ?? 'off') !== 'off')

async function onSyncNow() {
  running.value = true
  runError.value = null
  try {
    const report = await api<SyncReport>('/sync', { method: 'POST' })
    const n = Object.keys(report.providers).length
    toast(n === 0 ? 'No provider has a usable key, so nothing was synced.' : `Synced ${plural(n, 'provider')}.`)
    await sync.reload()
    emit('changed')
  } catch (e) {
    if (e instanceof ApiError) runError.value = e
    else throw e
  } finally {
    running.value = false
  }
}

async function onAuto(provider: string, e: Event) {
  const enabled = (e.target as HTMLInputElement).checked
  busyProvider.value = provider
  switchError.value = null
  try {
    await api('/sync/auto-approve', { method: 'PUT', body: { provider, enabled } })
  } catch (err) {
    if (err instanceof ApiError) switchError.value = err
    else throw err
  } finally {
    busyProvider.value = null
    await sync.reload()
  }
}

async function onFeed(e: Event) {
  const on = (e.target as HTMLInputElement).checked
  feedBusy.value = true
  feedMessage.value = ''
  switchError.value = null
  try {
    await api('/scores/feed', { method: 'PUT', body: { feed: on ? 'openrouter-benchmarks' : 'off' } })
    feedMessage.value = on ? 'On. The next sync reads quality scores from the feed.' : 'Off. Quality scores go back to estimates at the next sync.'
  } catch (err) {
    if (err instanceof ApiError) switchError.value = err
    else throw err
  } finally {
    feedBusy.value = false
    await sync.reload()
  }
}

function onRetry() { void sync.reload() }
</script>

<template>
  <section aria-label="Sync">
    <div class="sync-head">
      <div>
        <h2 class="block-title">Catalog sync</h2>
        <p class="muted" role="status" aria-live="polite">
          <template v-if="sync.loading.value && !sync.data.value">Loading the last run.</template>
          <template v-else-if="lastTime !== null">Last run {{ shortTime(lastTime) }}. It runs every 6 hours by itself.</template>
          <template v-else>It has not run yet. It runs every 6 hours by itself, or press Sync now.</template>
        </p>
      </div>
      <GwButton v-if="isAdmin" variant="primary" :busy="running" @click="onSyncNow">Sync now</GwButton>
    </div>

    <p v-if="runError" class="form-error" role="alert">{{ runError.message }} <span class="fix">{{ runError.fix }}</span></p>
    <p v-if="switchError" class="form-error" role="alert">{{ switchError.message }} <span class="fix">{{ switchError.fix }}</span></p>

    <GwTable
      :columns="columns" :rows="rows" row-key="provider" :loading="sync.loading.value && !sync.data.value" :error="sync.error.value"
      caption="Catalog sync result for each provider" :empty-text="emptyText"
      :loading-rows="3" :phone-sub="(r: Row) => [r.auto ? 'Approves new models' : 'New models wait for you']" @retry="onRetry"
    >
      <template #cell-provider="{ row }"><span>{{ providerName(row.provider) }}</span></template>
      <template #cell-result="{ row }">
        <span v-if="row.ok === null" class="muted">Not run</span>
        <span v-else-if="row.ok" class="pill pos">Worked</span>
        <span v-else class="failed"><span class="pill neg">Failed</span> <span class="muted">{{ row.error }}</span></span>
      </template>
      <template #cell-auto="{ row }">
        <label class="check-line">
          <input
            type="checkbox" class="switch" :checked="row.auto" :disabled="!isAdmin || busyProvider === row.provider"
            :aria-label="`Approve new ${providerName(row.provider)} models by themselves`" @change="onAuto(row.provider, $event)"
          >
          <span>{{ row.auto ? 'On' : 'Off' }}</span>
        </label>
      </template>
    </GwTable>
    <div class="pair-grid">
      <div class="panel">
        <h2 class="block-title">New models</h2>
        <p class="muted block-text">A model the sync finds starts as pending, and no call uses a pending model. Turn a provider's switch on to approve its new models as they appear. A model with no known price always waits.</p>
      </div>
      <div class="panel feed">
        <h2 class="block-title">Quality scores</h2>
        <label class="check-line feed-row">
          <input type="checkbox" class="switch" :checked="feedOn" :disabled="!isAdmin || feedBusy" aria-label="Use the quality score feed" @change="onFeed">
          <span>
            <strong>Take quality scores from a public benchmark</strong>
            <span class="muted block-text">Without it, scores are estimated from the price. An OpenRouter key is needed. Scores you set by hand are never replaced.</span>
          </span>
        </label>
        <p v-if="feedOn && sync.data.value?.scoreFeedAttribution" class="attribution">{{ sync.data.value.scoreFeedAttribution }}</p>
        <p class="saved" role="status" aria-live="polite">{{ feedMessage }}</p>
      </div>
    </div>
  </section>
</template>
