<script setup lang="ts">
import { t } from '../../i18n'
import { computed, ref } from 'vue'
import { api, type Page, type ProviderKey, type SyncReport } from '../../api'
import GwButton from '../../components/GwButton.vue'
import GwPanel from '../../components/GwPanel.vue'
import GwTable, { type GwColumn } from '../../components/GwTable.vue'
import { DASH, shortDate, shortTime } from '../../format'
import { rejectedProviders } from '../../models-logic'
import { providerName } from '../../setup-state'
import { toast } from '../../toast'
import { useLoad } from '../../use-load'
import KeyAddForm from './KeyAddForm.vue'
import KeyPanel from './KeyPanel.vue'

// Provider keys: the keys the gateway uses to call providers. Admin only. Each shows its label, its
// provider, and the last 4 characters. The key itself is never shown again after it is saved.
// This tab sits on the Models page. It reads the last model list update (as the Model list tab does),
// so a key the provider refused shows "Key rejected" here too, never "Active".
const keys = useLoad(() => api<Page<ProviderKey>>('/keys', { query: { limit: 200 } }))
const providers = useLoad(() => api<{ providers: string[] }>('/providers'))
const sync = useLoad(() => api<{ lastSync: SyncReport | null }>('/sync'))

/** True for a key in use when its provider refused the last update. A key added after that update
 * was not tried yet, so it is not marked. */
function isRejected(k: ProviderKey): boolean {
  const last = sync.data.value?.lastSync
  if (!last || k.status === 'retired' || k.created_at > last.time) return false
  return rejectedProviders(last).includes(k.provider)
}

const rows = computed(() => keys.data.value?.items ?? [])
const live = computed(() => rows.value.filter((k) => k.status !== 'retired').length)

const columns = computed<GwColumn<ProviderKey>[]>(() => [
  { key: 'label', label: t('Key'), phone: 'main', width: '26%' },
  { key: 'status', label: t('State'), phone: 'main', format: (k) => stateText(k) },
  { key: 'provider', label: t('Provider'), format: (k) => providerName(k.provider) },
  { key: 'last4', label: t('Ends in'), format: (k) => (k.last4 ? `…${k.last4}` : DASH) },
  { key: 'created_at', label: t('Added'), format: (k) => shortDate(k.created_at) },
])

const rejectedCount = computed(() => rows.value.filter(isRejected).length)
/** Keys in use that the provider did not refuse. A retired key is not counted as working. */
const working = computed(() => live.value - rejectedCount.value)

// Same wording as the opened key's own panel (KeyPanel.vue), so the list and the detail never disagree.
function stateText(k: ProviderKey): string {
  if (isRejected(k)) return t('Key rejected')
  if (k.status === 'draining') return k.drain_until ? t('Stops at {time}', { time: shortTime(k.drain_until) }) : t('Draining')
  return k.status === 'active' ? t('Active') : t('Stopped')
}

const adding = ref(false)
const form = ref<InstanceType<typeof KeyAddForm> | null>(null)
const open = ref<ProviderKey | null>(null)

function onAdd() { adding.value = true }
function onAddClose() {
  // The panel closing empties the secret field, so a key never waits on a hidden form.
  form.value?.reset()
  adding.value = false
}
function onSaved(key: ProviderKey) {
  adding.value = false
  toast(t('Saved the {provider} key "{label}". It ends in {last4}.', { provider: providerName(key.provider), label: key.label, last4: key.last4 }))
  void keys.reload()
}
/** The phone's second line. A rejected key leads with what to do about it. */
function phoneSub(k: ProviderKey): string[] {
  const out = [providerName(k.provider), k.last4 ? t('ends in {last4}', { last4: k.last4 }) : t('no digits')]
  return isRejected(k) ? [t('Add a new key from {provider}.', { provider: providerName(k.provider) }), ...out.slice(1)] : out
}
function onSelect(k: ProviderKey) { open.value = k }
function onKeyClose() { open.value = null }
function onChanged() { void keys.reload() }
function onRetry() { void keys.reload(); void sync.reload() }
const current = computed(() => (open.value ? rows.value.find((k) => k.id === open.value!.id) ?? open.value : null))
</script>

<template>
  <section :aria-label="t('Provider keys')">
    <div class="count-row">
      <p class="muted" role="status" aria-live="polite">
        <template v-if="keys.loading.value && !keys.data.value">{{ t('Loading the keys.') }}</template>
        <template v-else-if="rows.length > 0">
          {{ t('{ok} of {total} keys work.', { ok: working, total: rows.length }) }}
          <template v-if="rejectedCount > 0">{{ t('{n} rejected by their provider.', { n: rejectedCount }) }}</template>
        </template>
      </p>
      <GwButton variant="primary" @click="onAdd">{{ t('Add key') }}</GwButton>
    </div>

    <GwTable
      :columns="columns" :rows="rows" :loading="keys.loading.value && !keys.data.value" :error="keys.error.value" :caption="t('Provider keys')" selectable
      :empty-text="t('No provider key yet. Add one so the gateway can call a provider. It is stored encrypted and never shown again.')" :loading-rows="3"
      :phone-sub="phoneSub" @select="onSelect" @retry="onRetry"
    >
      <template #cell-label="{ row }">
        <span class="stack-main">{{ row.label }}</span>
        <span v-if="isRejected(row)" class="stack-sub">{{ t('Add a new key from {provider}.', { provider: providerName(row.provider) }) }}</span>
      </template>
      <template #cell-status="{ row }">
        <span v-if="isRejected(row)" class="pill neg">{{ stateText(row) }}</span>
        <span v-else-if="row.status === 'draining'" class="pill warn">{{ stateText(row) }}</span>
        <span v-else class="muted">{{ stateText(row) }}</span>
      </template>
      <template #cell-last4="{ row }"><span class="mono">{{ row.last4 ? `…${row.last4}` : DASH }}</span></template>
    </GwTable>
    <details class="replace-note">
      <summary>{{ t('How to replace a key') }}</summary>
      <ol class="steps">
        <li>{{ t('Add the new key.') }}</li>
        <li>{{ t('Open the old key and set it to stop in 24 hours. Calls use the new key first, and the old one still works.') }}</li>
        <li>{{ t('After 24 hours, delete the old key.') }}</li>
      </ol>
    </details>

    <GwPanel :open="adding" :title="t('Add a provider key')" :description="t('The key is stored encrypted. You will not see it again.')" @close="onAddClose">
      <KeyAddForm ref="form" :providers="providers.data.value?.providers ?? []" :keys="rows" @saved="onSaved" />
    </GwPanel>
    <KeyPanel :provider-key="current" :rejected="current ? isRejected(current) : false" @close="onKeyClose" @changed="onChanged" />
  </section>
</template>

<style scoped>
/* a closed disclosure reads as a quiet link; the steps only show once an admin asks for them */
.replace-note { max-width: 760px; margin-top: 24px; }
.replace-note summary { cursor: pointer; color: var(--muted); }
.replace-note[open] summary { margin-bottom: 12px; }
</style>
