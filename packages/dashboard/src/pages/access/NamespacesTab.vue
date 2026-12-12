<script setup lang="ts">
import { t } from '../../i18n'
import { computed, ref, watch } from 'vue'
import { api, ApiError, type GatewayToken, type Namespace, type Page } from '../../api'
import GwButton from '../../components/GwButton.vue'
import GwPanel from '../../components/GwPanel.vue'
import GwTable, { type GwColumn } from '../../components/GwTable.vue'
import { presetSpan } from '../../filters'
import { count, money, plural, shortTime } from '../../format'
import { session } from '../../session'
import { toast } from '../../toast'
import StepApp from '../setup/StepApp.vue'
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

// Add app is the same flow as setup's app step: a plain name, one press, then the key and a test.
const adding = ref(false)
// A new number each time the panel opens, so the form starts empty and no old key is left in it.
const addRun = ref(0)
const tokens = useLoad(() => api<Page<GatewayToken>>('/tokens', { query: { limit: 200 } }))
const user = computed(() => session.state?.user ?? null)

function onAdd() { addRun.value += 1; adding.value = true }
function onAddClose() { adding.value = false }
function onAdded() {
  void list.reload()
  void tokens.reload()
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

/** Does an access key's app pattern name this app? "*" is left out: a key for every app is not this app's key. */
function names(pattern: string, app: string): boolean {
  if (pattern === app) return true
  if (!pattern.endsWith('.*') || pattern === '*') return false
  const prefix = pattern.slice(0, -2)
  return app === prefix || app.startsWith(prefix + '.')
}
/** The access keys, still usable, that were made for this app by name. */
const appKeys = computed(() => {
  const app = open.value?.name
  if (!app) return []
  return (tokens.data.value?.items ?? []).filter((k) => k.revoked_at === null && k.allowed_namespaces.some((p) => names(p, app)))
})
const newKeyLink = computed(() => ({ path: '/access', query: { tab: 'tokens', new: '1', app: open.value?.name ?? '' } }))
const callsLink = computed(() => ({ path: '/logs', query: { namespace: open.value?.name ?? '' } }))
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
      :empty-text="t('No app yet. An app is anything that uses AI through this gateway, such as a chat on your website or a script. Add the first one.')" :loading-rows="5"
      :phone-sub="(n: Namespace) => [t('{spend} in 30 days', { spend: money(n.spend_usd) })]" @select="onSelect" @retry="onRetry"
    >
      <template #cell-name="{ row }"><span class="mono">{{ row.name }}</span></template>
    </GwTable>

    <GwPanel :open="adding" :title="t('Add an app')" :description="t('An app is anything that uses AI through this gateway. Its calls and costs are counted apart.')" @close="onAddClose">
      <StepApp v-if="adding && user" :key="addRun" mode="add" :namespaces="rows" :tokens="tokens.data.value?.items ?? []" :user="user" @created="onAdded" />
    </GwPanel>

    <GwPanel :open="open !== null" :title="open?.name ?? ''" :description="open ? t('Added {when}. {calls} calls and {spend} in the last 30 days.', { when: shortTime(open.created_at), calls: count(open.calls), spend: money(open.spend_usd) }) : ''" @close="onPanelClose">
      <template v-if="open">
        <section class="block" aria-labelledby="n-keys">
          <h3 id="n-keys">{{ t('Access keys for this app') }}</h3>
          <ul v-if="appKeys.length" class="app-keys">
            <li v-for="k in appKeys" :key="k.id">{{ k.label }}</li>
          </ul>
          <p v-else class="muted">{{ t('No access key names this app yet. Keys for all apps can call it too.') }}</p>
          <p class="app-links">
            <RouterLink class="card-link" :to="newKeyLink">{{ t('New access key for this app') }}</RouterLink>
            <RouterLink class="card-link" :to="callsLink">{{ t("See this app's calls") }}</RouterLink>
          </p>
        </section>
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

<style scoped>
.app-keys { margin: 0 0 8px; padding-left: 18px; }
.app-links { display: flex; flex-wrap: wrap; gap: 8px 20px; margin-top: 8px; }
</style>
