<script setup lang="ts">
import { computed, ref } from 'vue'
import { api, type Page, type ProviderKey } from '../../api'
import GwButton from '../../components/GwButton.vue'
import GwPanel from '../../components/GwPanel.vue'
import GwTable, { type GwColumn } from '../../components/GwTable.vue'
import { DASH, shortTime } from '../../format'
import { providerName } from '../../setup-state'
import { toast } from '../../toast'
import { useLoad } from '../../use-load'
import KeyAddForm from './KeyAddForm.vue'
import KeyPanel from './KeyPanel.vue'

// Provider keys: the keys the gateway uses to call providers. Admin only. Each shows its label, its
// provider, and the last 4 characters. The key itself is never shown again after it is saved.
const keys = useLoad(() => api<Page<ProviderKey>>('/keys', { query: { limit: 200 } }))
const providers = useLoad(() => api<{ providers: string[] }>('/providers'))

const rows = computed(() => keys.data.value?.items ?? [])
const live = computed(() => rows.value.filter((k) => k.status !== 'retired').length)

const columns: GwColumn<ProviderKey>[] = [
  { key: 'label', label: 'Key', phone: 'main', width: '26%' },
  { key: 'status', label: 'State', phone: 'main' },
  { key: 'provider', label: 'Provider', format: (k) => providerName(k.provider) },
  { key: 'last4', label: 'Ends in', format: (k) => (k.last4 ? `…${k.last4}` : DASH) },
  { key: 'created_at', label: 'Added', format: (k) => shortTime(k.created_at) },
]

function stateText(k: ProviderKey): string {
  if (k.status === 'draining') return k.drain_until ? `Draining until ${shortTime(k.drain_until)}` : 'Draining'
  return k.status === 'active' ? 'Active' : 'Retired'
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
  toast(`Saved the ${providerName(key.provider)} key "${key.label}". It ends in ${key.last4}.`)
  void keys.reload()
}
function onSelect(k: ProviderKey) { open.value = k }
function onKeyClose() { open.value = null }
function onChanged() { void keys.reload() }
function onRetry() { void keys.reload() }
const current = computed(() => (open.value ? rows.value.find((k) => k.id === open.value!.id) ?? open.value : null))
</script>

<template>
  <section aria-label="Provider keys">
    <div class="count-row">
      <p class="muted" role="status" aria-live="polite">
        <template v-if="keys.loading.value && !keys.data.value">Loading the keys.</template>
        <template v-else>{{ live }} in use of {{ rows.length }}.</template>
      </p>
      <GwButton variant="primary" @click="onAdd">Add key</GwButton>
    </div>

    <div class="with-aside">
    <GwTable
      :columns="columns" :rows="rows" :loading="keys.loading.value && !keys.data.value" :error="keys.error.value" caption="Provider keys" selectable
      empty-text="No provider key yet. Add one so the gateway can call a provider." :loading-rows="3"
      :phone-sub="(k: ProviderKey) => [providerName(k.provider), k.last4 ? `ends in ${k.last4}` : 'no digits']" @select="onSelect" @retry="onRetry"
    >
      <template #cell-status="{ row }">
        <span class="pill" :class="{ pos: row.status === 'active', warn: row.status === 'draining' }">{{ stateText(row) }}</span>
      </template>
      <template #cell-last4="{ row }"><span class="mono">{{ row.last4 ? `…${row.last4}` : DASH }}</span></template>
    </GwTable>
    <aside class="panel aside">
      <h2 class="block-title">Changing a key without a gap</h2>
      <ol class="steps">
        <li>Add the new key.</li>
        <li>Open the old key and drain it for 24 hours. Calls prefer the new key, and the old one still works.</li>
        <li>When the hours end, retire the old key. Then delete it.</li>
      </ol>
    </aside>
    </div>

    <GwPanel :open="adding" title="Add a provider key" description="The key is stored encrypted. You will not see it again." @close="onAddClose">
      <KeyAddForm ref="form" :providers="providers.data.value?.providers ?? []" @saved="onSaved" />
    </GwPanel>
    <KeyPanel :provider-key="current" @close="onKeyClose" @changed="onChanged" />
  </section>
</template>
