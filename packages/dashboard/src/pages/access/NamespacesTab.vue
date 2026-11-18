<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { api, ApiError, type Namespace, type Page } from '../../api'
import GwButton from '../../components/GwButton.vue'
import GwField from '../../components/GwField.vue'
import GwPanel from '../../components/GwPanel.vue'
import GwTable, { type GwColumn } from '../../components/GwTable.vue'
import { count, money, plural, shortTime } from '../../format'
import { toast } from '../../toast'
import { useLoad } from '../../use-load'

// Namespaces: one name for each use of AI. Calls and spend are the last 30 days. Text logging is a
// setting only for now: the gateway does not record prompts or answers yet, so the note says so.
// Admin only.
const list = useLoad(() => api<Page<Namespace>>('/namespaces', { query: { limit: 200 } }))
const rows = computed(() => list.data.value?.items ?? [])

const columns: GwColumn<Namespace>[] = [
  { key: 'name', label: 'Namespace', phone: 'main', width: '34%' },
  { key: 'calls', label: 'Calls, 30 days', numeric: true, phone: 'main', format: (n) => count(n.calls) },
  { key: 'spend_usd', label: 'Spend, 30 days', numeric: true, format: (n) => money(n.spend_usd) },
  { key: 'log_text', label: 'Text logging', format: (n) => (n.log_text ? `On, ${n.text_retention_days ?? 'default'} days` : 'Off') },
]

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
  if (!NAME.test(n)) { nameError.value = 'Use lowercase letters, digits and dashes, with up to 5 parts joined by dots, such as billing.invoices.'; return }
  busy.value = true
  nameError.value = null
  try {
    await api('/namespaces', { body: { name: n } })
    adding.value = false
    toast(`Added the namespace ${n}. Callers can use it now.`)
    await list.reload()
  } catch (e) {
    if (e instanceof ApiError) nameError.value = e
    else throw e
  } finally {
    busy.value = false
  }
}

// One namespace, in a side panel.
const open = ref<Namespace | null>(null)
const logText = ref(false)
const days = ref('')
const saveBusy = ref(false)
const saveError = ref<ApiError | null>(null)
const saved = ref('')
const askDelete = ref(false)
const deleteBusy = ref(false)
const deleteError = ref<ApiError | null>(null)

watch(open, (n) => {
  if (!n) return
  logText.value = n.log_text
  days.value = n.text_retention_days === null ? '' : String(n.text_retention_days)
  saveError.value = null
  saved.value = ''
  askDelete.value = false
  deleteError.value = null
})

function onSelect(n: Namespace) { open.value = n }
function onPanelClose() { open.value = null }
function onLogText(e: Event) { logText.value = (e.target as HTMLInputElement).checked }

async function onSave() {
  if (!open.value) return
  const t = days.value.trim()
  if (t !== '' && !/^\d+$/.test(t)) { saveError.value = new ApiError(400, 'invalid_input', 'Keep text for a whole number of days.', 'Use 1 to 3650, or leave it empty.'); return }
  saveBusy.value = true
  saveError.value = null
  saved.value = ''
  try {
    await api(`/namespaces/${encodeURIComponent(open.value.name)}`, { method: 'PATCH', body: { log_text: logText.value, text_retention_days: t === '' ? null : Number(t) } })
    saved.value = logText.value ? 'Saved. Text logging is on for this namespace, but the gateway does not record text yet.' : 'Saved. Text logging is off.'
    await list.reload()
  } catch (e) {
    if (e instanceof ApiError) saveError.value = e
    else throw e
  } finally {
    saveBusy.value = false
  }
}

function onAskDelete() { askDelete.value = true }
function onCancelDelete() { askDelete.value = false }
async function onDelete() {
  if (!open.value) return
  deleteBusy.value = true
  deleteError.value = null
  try {
    await api(`/namespaces/${encodeURIComponent(open.value.name)}`, { method: 'DELETE' })
    toast(`Deleted the namespace ${open.value.name}.`)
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
  <section aria-label="Namespaces">
    <div class="count-row">
      <p class="muted" role="status" aria-live="polite">
        <template v-if="list.loading.value && !list.data.value">Loading the namespaces.</template>
        <template v-else>{{ plural(rows.length, 'namespace') }}.</template>
      </p>
      <GwButton variant="primary" @click="onAdd">Add namespace</GwButton>
    </div>

    <GwTable
      :columns="columns" :rows="rows" row-key="name" :loading="list.loading.value && !list.data.value" :error="list.error.value" caption="Namespaces" selectable
      empty-text="No namespace yet. Callers must name a registered namespace, so add the first one." :loading-rows="5"
      :phone-sub="(n: Namespace) => [money(n.spend_usd) + ' in 30 days', n.log_text ? 'text logging on' : 'text logging off']" @select="onSelect" @retry="onRetry"
    >
      <template #cell-name="{ row }"><span class="mono">{{ row.name }}</span></template>
    </GwTable>
    <p class="muted foot-note">Text logging is a setting only for now. The gateway does not record prompts or answers yet, so turning it on stores nothing.</p>

    <GwPanel :open="adding" title="Add a namespace" description="A namespace names one use of AI. Every call carries one." @close="onAddClose">
      <form class="panel-form" novalidate @submit.prevent="onCreate">
        <GwField v-slot="{ id, describedBy, invalid }" label="Name" hint="Lowercase letters, digits and dashes. Up to 5 parts joined by dots, such as billing.invoices." :error="nameError">
          <input :id="id" v-model="name" class="input mono-input" autocomplete="off" spellcheck="false" maxlength="200" :aria-describedby="describedBy" :aria-invalid="invalid">
        </GwField>
        <div class="form-actions"><GwButton variant="primary" type="submit" :busy="busy">Add namespace</GwButton></div>
      </form>
    </GwPanel>

    <GwPanel :open="open !== null" :title="open?.name ?? ''" :description="open ? `Added ${shortTime(open.created_at)}. ${count(open.calls)} calls and ${money(open.spend_usd)} in the last 30 days.` : ''" @close="onPanelClose">
      <template v-if="open">
        <section class="block" aria-labelledby="n-text">
          <h3 id="n-text">Text logging</h3>
          <p class="muted">A setting only for now. The gateway does not record prompts or answers yet.</p>
          <form class="panel-form" novalidate @submit.prevent="onSave">
            <label class="check-line"><input type="checkbox" class="switch" :checked="logText" aria-label="Log the text of calls" @change="onLogText"><span>{{ logText ? 'On' : 'Off' }}</span></label>
            <GwField v-if="logText" v-slot="{ id, describedBy }" label="Keep text for how many days" hint="Empty uses the default.">
              <input :id="id" v-model="days" class="input num-input" inputmode="numeric" autocomplete="off" :aria-describedby="describedBy">
            </GwField>
            <p v-if="saveError" class="form-error" role="alert">{{ saveError.message }} <span class="fix">{{ saveError.fix }}</span></p>
            <p class="saved" role="status" aria-live="polite">{{ saved }}</p>
            <div class="form-actions"><GwButton variant="outline" type="submit" :busy="saveBusy">Save</GwButton></div>
          </form>
        </section>

        <section class="block danger-block" aria-labelledby="n-delete">
          <h3 id="n-delete">Delete</h3>
          <p>A namespace that a tier setting, a rule, or an alert rule still names cannot be deleted. The gateway lists what to change first.</p>
          <div v-if="!askDelete" class="form-actions"><GwButton variant="danger" @click="onAskDelete">Delete this namespace</GwButton></div>
          <div v-else class="form-actions">
            <GwButton variant="danger" :busy="deleteBusy" @click="onDelete">Yes, delete {{ open.name }}</GwButton>
            <GwButton variant="ghost" :disabled="deleteBusy" @click="onCancelDelete">Keep it</GwButton>
          </div>
          <p v-if="deleteError" class="form-error" role="alert">{{ deleteError.message }} <span class="fix">{{ deleteError.fix }}</span></p>
        </section>
      </template>
    </GwPanel>
  </section>
</template>
