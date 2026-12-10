<script setup lang="ts">
import { computed, ref } from 'vue'
import { api, ApiError, type Page, type ProviderKey, type SyncReport } from '../../api'
import GwButton from '../../components/GwButton.vue'
import GwTable, { type GwColumn } from '../../components/GwTable.vue'
import { count, DASH, plural, shortTime } from '../../format'
import { t } from '../../i18n'
import { providerName } from '../../setup-state'
import { toast } from '../../toast'
import { useLoad } from '../../use-load'

// Sync: the last run of the catalog sync for each provider, "Sync now", the switches that allow new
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

const columns = computed<GwColumn<Row>[]>(() => [
  { key: 'provider', label: t('Provider'), phone: 'main', width: '24%' },
  { key: 'result', label: t('Last run'), phone: 'main' },
  { key: 'added', label: t('Added'), numeric: true, format: (r) => (r.added === null ? DASH : count(r.added)) },
  { key: 'updated', label: t('Updated'), numeric: true, format: (r) => (r.updated === null ? DASH : count(r.updated)) },
  { key: 'retired', label: t('Retired'), numeric: true, format: (r) => (r.retired === null ? DASH : count(r.retired)) },
  { key: 'auto', label: t('Allow new models'), width: '190px', phone: 'main' },
])

const emptyText = computed(() => (sync.data.value?.lastSync
  ? t('The last update found no provider key. Add a provider key under Access, then press Update now.')
  : t('The model list has not been updated yet. Add a provider key under Access, then press Update now.')))
const lastTime = computed(() => sync.data.value?.lastSync?.time ?? null)
const feedOn = computed(() => (sync.data.value?.scoreFeed ?? 'off') !== 'off')

async function onSyncNow() {
  running.value = true
  runError.value = null
  try {
    const report = await api<SyncReport>('/sync', { method: 'POST' })
    const n = Object.keys(report.providers).length
    toast(n === 0 ? t('No provider has a usable key, so nothing was synced.') : t('Synced {providers}.', { providers: plural(n, 'provider') }))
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
    feedMessage.value = on ? t('On. The next sync reads quality scores from the feed.') : t('Off. Quality scores go back to estimates at the next sync.')
  } catch (err) {
    if (err instanceof ApiError) switchError.value = err
    else throw err
  } finally {
    feedBusy.value = false
    await sync.reload()
  }
}

function onRetry() { void sync.reload() }

/** The common sync failures, in plain words. Anything else keeps the gateway's own message, which
 * is already written for a person to read, over showing a raw HTTP code. */
function syncFailureText(error: string | null): string {
  if (!error) return t('Failed.')
  if (error.includes('401') || error.includes('403')) return t('The key was rejected.')
  if (error.includes('429')) return t('Too busy. Try again soon.')
  if (/\b5\d{2}\b/.test(error)) return t('No answer from the provider.')
  return error
}

/** The phone row's second line: what the last run changed. The switch beside it says on or off. */
function syncSub(r: Row): string[] {
  // A failed or skipped run changed nothing, and the Last run column already says why.
  if (r.added === null || r.ok !== true) return []
  return [t('{added} added, {updated} updated, {retired} retired', { added: count(r.added), updated: count(r.updated ?? 0), retired: count(r.retired ?? 0) })]
}
</script>

<template>
  <section :aria-label="t('Updates')">
    <div class="sync-head">
      <div>
        <h2 class="block-title">{{ t('Model list update') }}</h2>
        <p class="muted" role="status" aria-live="polite">
          <template v-if="sync.loading.value && !sync.data.value">{{ t('Loading the last run.') }}</template>
          <template v-else-if="lastTime !== null">{{ t('Last run {time}. It runs every 6 hours by itself.', { time: shortTime(lastTime) }) }}</template>
          <template v-else>{{ t('It has not run yet. It runs every 6 hours by itself, or press Update now.') }}</template>
        </p>
      </div>
      <GwButton v-if="isAdmin" variant="primary" :busy="running" @click="onSyncNow">{{ t('Update now') }}</GwButton>
    </div>

    <p v-if="runError" class="form-error" role="alert">{{ runError.message }} <span class="fix">{{ runError.fix }}</span></p>
    <p v-if="switchError" class="form-error" role="alert">{{ switchError.message }} <span class="fix">{{ switchError.fix }}</span></p>

    <GwTable
      :columns="columns" :rows="rows" row-key="provider" :loading="sync.loading.value && !sync.data.value" :error="sync.error.value"
      :caption="t('Model list update result for each provider')" :empty-text="emptyText"
      :loading-rows="3" :phone-sub="syncSub" @retry="onRetry"
    >
      <template #cell-provider="{ row }"><span>{{ providerName(row.provider) }}</span></template>
      <template #cell-result="{ row }">
        <span v-if="row.ok === null" class="muted">{{ t('Not run') }}</span>
        <span v-else-if="row.ok" class="pill pos">{{ t('Worked') }}</span>
        <span v-else class="failed">
          <span class="pill neg">{{ t('Failed') }}</span>
          <span class="muted">{{ syncFailureText(row.error) }}</span>
          <RouterLink v-if="isAdmin" class="card-link" :to="{ path: '/access', query: { tab: 'keys' } }">{{ t('Check it on the Provider keys tab') }}</RouterLink>
        </span>
      </template>
      <template #cell-auto="{ row }">
        <label class="check-line">
          <input
            type="checkbox" class="switch" :checked="row.auto" :disabled="!isAdmin || busyProvider === row.provider"
            :aria-label="t('Allow new {provider} models by themselves', { provider: providerName(row.provider) })" @change="onAuto(row.provider, $event)"
          >
          <span>{{ row.auto ? t('On') : t('Off') }}</span>
        </label>
      </template>
    </GwTable>
    <div class="pair-grid">
      <div class="panel">
        <h2 class="block-title">{{ t('New models') }}</h2>
        <p class="muted block-text">{{ t("A new model in the list starts as not allowed, and no call uses it. Turn a provider's switch on to allow its new models as they appear. A model with no known price always waits.") }}</p>
      </div>
      <div class="panel feed">
        <h2 class="block-title">{{ t('Quality scores') }}</h2>
        <label class="check-line feed-row">
          <input type="checkbox" class="switch" :checked="feedOn" :disabled="!isAdmin || feedBusy" :aria-label="t('Use the quality score feed')" @change="onFeed">
          <span>
            <strong>{{ t('Take quality scores from a public benchmark') }}</strong>
            <span class="muted block-text">{{ t('Without it, scores are estimated from the price. An OpenRouter key is needed. Scores you set by hand are never replaced.') }}</span>
          </span>
        </label>
        <p v-if="feedOn && sync.data.value?.scoreFeedAttribution" class="attribution">{{ sync.data.value.scoreFeedAttribution }}</p>
        <p class="saved" role="status" aria-live="polite">{{ feedMessage }}</p>
      </div>
    </div>
  </section>
</template>
