<script setup lang="ts">
import { t } from '../../i18n'
import { computed, ref, watch } from 'vue'
import { api, ApiError, type Namespace, type Page } from '../../api'
import GwButton from '../../components/GwButton.vue'
import GwField from '../../components/GwField.vue'
import GwPanel from '../../components/GwPanel.vue'
import GwTable, { type GwColumn } from '../../components/GwTable.vue'
import { presetSpan } from '../../filters'
import { count, money, plural, shortTime } from '../../format'
import { toast } from '../../toast'
import { useLoad } from '../../use-load'

// Apps: one short name for each use of AI. Calls and spend are the last 30 days, the same window
// and the same call definition as Overview's "Last 30 days" (round 12 finding 2), so the numbers agree.
const list = useLoad(() => api<Page<Namespace>>('/namespaces', { query: { limit: 200, from: presetSpan('30d', Date.now()).from } }))
const rows = computed(() => list.data.value?.items ?? [])

const columns = computed<GwColumn<Namespace>[]>(() => [
  { key: 'name', label: t('Short name'), phone: 'main', width: '34%' },
  { key: 'calls', label: t('Calls, last 30 days'), numeric: true, phone: 'main', format: (n) => count(n.calls) },
  { key: 'spend_usd', label: t('Spend, last 30 days'), numeric: true, format: (n) => money(n.spend_usd) },
])

// The same rule the gateway checks: 1 to 5 parts of lowercase letters, digits and dashes, joined by dots.
const NAME = /^[a-z0-9-]+(\.[a-z0-9-]+){0,4}$/

const adding = ref(false)
const name = ref('')
const nameError = ref<ApiError | string | null>(null)
const busy = ref(false)

function onAdd() { adding.value = true; name.value = ''; nameError.value = null }
function onAddClose() { adding.value = false }
async function onCreate() {
  const n = name.value.trim()
  if (!NAME.test(n)) { nameError.value = t('Use lowercase letters, digits and dashes, with up to 5 parts joined by dots, such as billing.invoices.'); return }
  busy.value = true
  nameError.value = null
  try {
    await api('/namespaces', { body: { name: n } })
    adding.value = false
    toast(t('Added the app {name}. Callers can use it now.', { name: n }))
    await list.reload()
  } catch (e) {
    if (e instanceof ApiError) nameError.value = e
    else throw e
  } finally {
    busy.value = false
  }
}

// One app, in a side panel.
const open = ref<Namespace | null>(null)
const askDelete = ref(false)
const deleteBusy = ref(false)
const deleteError = ref<ApiError | null>(null)

watch(open, (n) => {
  if (!n) return
  askDelete.value = false
  deleteError.value = null
})

function onSelect(n: Namespace) { open.value = n }
function onPanelClose() { open.value = null }

function onAskDelete() { askDelete.value = true }
function onCancelDelete() { askDelete.value = false }
async function onDelete() {
  if (!open.value) return
  deleteBusy.value = true
  deleteError.value = null
  try {
    await api(`/namespaces/${encodeURIComponent(open.value.name)}`, { method: 'DELETE' })
    toast(t('Deleted the app {name}.', { name: open.value.name }))
    open.value = null
    await list.reload()
  } catch (e) {
    if (e instanceof ApiError) { deleteError.value = e; askDelete.value = false }
    else throw e
  } finally {
    deleteBusy.value = false
  }
}
function onRetry() { void list.reload() }
</script>

<template>
  <section :aria-label="t('Apps')">
    <div class="count-row">
      <p class="muted" role="status" aria-live="polite">
        <template v-if="list.loading.value && !list.data.value">{{ t('Loading the apps.') }}</template>
        <template v-else>{{ t('{count}.', { count: plural(rows.length, 'app') }) }}</template>
      </p>
      <GwButton variant="primary" @click="onAdd">{{ t('Add app') }}</GwButton>
    </div>

    <GwTable
      :columns="columns" :rows="rows" row-key="name" :loading="list.loading.value && !list.data.value" :error="list.error.value" :caption="t('Apps')" selectable
      :empty-text="t('No app yet. Callers must name a registered app, so add the first one.')" :loading-rows="5"
      :phone-sub="(n: Namespace) => [t('{spend} in 30 days', { spend: money(n.spend_usd) })]" @select="onSelect" @retry="onRetry"
    >
      <template #cell-name="{ row }"><span class="mono">{{ row.name }}</span></template>
    </GwTable>

    <GwPanel :open="adding" :title="t('Add an app')" :description="t('An app is anything that uses AI through this gateway. Every call carries one.')" @close="onAddClose">
      <form class="panel-form" novalidate @submit.prevent="onCreate">
        <GwField v-slot="{ id, describedBy, invalid }" :label="t('Short name')" :hint="t('Lowercase letters, digits and dashes. Up to 5 parts joined by dots, such as billing.invoices.')" :error="nameError">
          <input :id="id" v-model="name" class="input mono-input" autocomplete="off" spellcheck="false" maxlength="200" :aria-describedby="describedBy" :aria-invalid="invalid">
        </GwField>
        <div class="form-actions"><GwButton variant="primary" type="submit" :busy="busy">{{ t('Add app') }}</GwButton></div>
      </form>
    </GwPanel>

    <GwPanel :open="open !== null" :title="open?.name ?? ''" :description="open ? t('Added {when}. {calls} calls and {spend} in the last 30 days.', { when: shortTime(open.created_at), calls: count(open.calls), spend: money(open.spend_usd) }) : ''" @close="onPanelClose">
      <template v-if="open">
        <section class="block danger-block" aria-labelledby="n-delete">
          <h3 id="n-delete">{{ t('Delete') }}</h3>
          <p>{{ t('An app that a model choice setting, a rule, or an alert rule still names cannot be deleted. The gateway lists what to change first.') }}</p>
          <div v-if="!askDelete" class="form-actions"><GwButton variant="danger" @click="onAskDelete">{{ t('Delete this app') }}</GwButton></div>
          <div v-else class="form-actions">
            <GwButton variant="danger" :busy="deleteBusy" @click="onDelete">{{ t('Yes, delete {name}', { name: open.name }) }}</GwButton>
            <GwButton variant="ghost" :disabled="deleteBusy" @click="onCancelDelete">{{ t('Keep it') }}</GwButton>
          </div>
          <p v-if="deleteError" class="form-error" role="alert">{{ deleteError.message }} <span class="fix">{{ deleteError.fix }}</span></p>
        </section>
      </template>
    </GwPanel>
  </section>
</template>
