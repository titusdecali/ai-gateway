<script setup lang="ts">
import { t } from '../../i18n'
import { computed, onMounted, ref } from 'vue'
import { api, ApiError, type CatalogModel, type ProviderKey, type SyncReport, type SyncSettings } from '../../api'
import GwButton from '../../components/GwButton.vue'
import GwEmpty from '../../components/GwEmpty.vue'
import { count, perMillion } from '../../format'
import { providerName } from '../../setup-state'

// Step 3: which models the team may use. One choice: allow all of them (new ones too), or choose.
// The model list is fetched from the provider on its own when the step opens. Nothing is called
// "sync", "approve" or "pending" here: a model is allowed or not.
const props = defineProps<{ keys: ProviderKey[]; models: CatalogModel[] }>()
const emit = defineEmits<{ changed: [] }>()

// A real provider lists hundreds of models. Show a few at a time; the search finds the rest.
const ROWS_SHOWN = 8

type Mode = 'all' | 'choose'

const settings = ref<SyncSettings | null>(null)
const fetching = ref(false)
const fetchError = ref<ApiError | null>(null)
const modeBusy = ref<Mode | null>(null)
const modeError = ref<ApiError | null>(null)
// The person's pick on this visit. Before a pick, the saved setting decides what is shown.
const picked = ref<Mode | null>(null)
const query = ref('')
const shown = ref(ROWS_SHOWN)
const working = ref<string | null>(null)
const rowError = ref<{ id: string; error: ApiError } | null>(null)

const providers = computed(() => [...new Set(props.keys.filter((k) => k.status !== 'retired').map((k) => k.provider))])
const providerNames = computed(() => providers.value.map(providerName).join(', '))
const listed = computed(() => props.models.filter((m) => m.status !== 'retired' && providers.value.includes(m.provider)))
const allowed = computed(() => listed.value.filter((m) => m.status === 'active').length)
// What "Allow all" turns on: every model with a known price.
const priced = computed(() => listed.value.filter((m) => m.priceSource !== 'none').length)
const savedMode = computed<Mode | null>(() => {
  if (!settings.value) return null
  // Nothing allowed yet means no choice was made, whatever an older setting says.
  if (allowed.value === 0) return null
  if (providers.value.length > 0 && providers.value.every((p) => settings.value!.autoApprove[p] === true)) return 'all'
  return 'choose'
})
const mode = computed<Mode | null>(() => picked.value ?? savedMode.value)
const matching = computed(() => {
  const q = query.value.trim().toLowerCase()
  return q ? listed.value.filter((m) => m.id.toLowerCase().includes(q)) : listed.value
})
const visible = computed(() => matching.value.slice(0, shown.value))
const emptyText = computed(() => t('No model matches "{query}".', { query: query.value.trim() }))

async function loadSettings() {
  try {
    settings.value = await api<SyncSettings>('/sync')
  } catch (e) {
    if (e instanceof ApiError) fetchError.value = e
  }
}

/** Asks each provider for its current models. Runs by itself the first time the step opens. */
async function fetchModels() {
  fetching.value = true
  fetchError.value = null
  try {
    await api<SyncReport>('/sync', { method: 'POST' })
    await loadSettings()
    emit('changed')
  } catch (e) {
    if (e instanceof ApiError) fetchError.value = e
  } finally {
    fetching.value = false
  }
}

async function setMode(next: Mode) {
  const before = picked.value
  picked.value = next
  modeBusy.value = next
  modeError.value = null
  try {
    for (const provider of providers.value) await api('/models/access', { method: 'PUT', body: { provider, mode: next } })
    await loadSettings()
    emit('changed')
  } catch (e) {
    // The choice did not take. Show what is really in effect.
    picked.value = before
    if (e instanceof ApiError) modeError.value = e
  } finally {
    modeBusy.value = null
  }
}

function onPickAll() { void setMode('all') }
function onPickChoose() { void setMode('choose') }
function onRefresh() { void fetchModels() }

async function onToggle(m: CatalogModel) {
  working.value = m.id
  rowError.value = null
  try {
    await api(`/models/${m.id.split('/').map(encodeURIComponent).join('/')}/status`, { body: { status: m.status === 'active' ? 'pending' : 'active' } })
    emit('changed')
  } catch (e) {
    if (e instanceof ApiError) rowError.value = { id: m.id, error: e }
  } finally {
    working.value = null
  }
}

/** The whole row turns a model on or off, not only the small switch. */
function onRowClick(m: CatalogModel, e: MouseEvent) {
  if ((e.target as HTMLElement).closest('input, label, button')) return
  if (working.value === m.id || m.priceSource === 'none') return
  void onToggle(m)
}

function onShowMore() {
  shown.value += ROWS_SHOWN
}

function onSearch() {
  shown.value = ROWS_SHOWN
}

onMounted(async () => {
  await loadSettings()
  if (listed.value.length === 0 && providers.value.length > 0) await fetchModels()
})
</script>

<template>
  <div class="step-form wide">
    <p v-if="fetching && listed.length === 0" class="muted" aria-live="polite">{{ t('Getting the model list from {providers}…', { providers: providerNames }) }}</p>
    <p v-if="fetchError" class="form-error" role="alert">
      {{ fetchError.message }} <span>{{ fetchError.fix }}</span>
      <GwButton variant="outline" @click="onRefresh">{{ t('Try again') }}</GwButton>
    </p>

    <template v-if="listed.length > 0">
      <fieldset class="choices">
        <legend class="visually-hidden">{{ t('Which models can your team use?') }}</legend>
        <label class="choice" :class="{ on: mode === 'all', busy: modeBusy !== null }">
          <input type="radio" name="model-mode" class="visually-hidden" :checked="mode === 'all'" :disabled="modeBusy !== null" @change="onPickAll">
          <span class="dot" aria-hidden="true" />
          <span class="choice-text">
            <strong>{{ t('Allow all models') }} <span class="tag">{{ t('Recommended') }}</span></strong>
            <span class="muted">{{ t('Your team can use all {n} models from {providers}, and new ones as they come out.', { n: count(priced), providers: providerNames }) }}</span>
          </span>
        </label>
        <label class="choice" :class="{ on: mode === 'choose', busy: modeBusy !== null }">
          <input type="radio" name="model-mode" class="visually-hidden" :checked="mode === 'choose'" :disabled="modeBusy !== null" @change="onPickChoose">
          <span class="dot" aria-hidden="true" />
          <span class="choice-text">
            <strong>{{ t('Choose models') }}</strong>
            <span class="muted">{{ t('Only the models you turn on can be used. New models stay off until you turn them on.') }}</span>
          </span>
        </label>
      </fieldset>
      <p v-if="modeError" class="form-error" role="alert">{{ modeError.message }} <span>{{ modeError.fix }}</span></p>
      <p v-if="mode === 'all' && modeBusy === null && priced < listed.length" class="result" aria-live="polite">
        {{ t('{allowed} of {total} models are allowed. Models without a known price stay off, so their cost can be counted first.', { allowed: count(allowed), total: count(listed.length) }) }}
      </p>

      <template v-if="mode === 'choose'">
        <div class="list-head">
          <p aria-live="polite" class="num">{{ t('{allowed} of {total} models allowed.', { allowed: count(allowed), total: count(listed.length) }) }}</p>
          <label class="search">
            <span class="visually-hidden">{{ t('Search models') }}</span>
            <input v-model="query" class="input" type="search" :placeholder="t('Search models')" autocomplete="off" @input="onSearch">
          </label>
        </div>
        <p v-if="priced < listed.length" class="muted price-note">{{ t('Models without a known price stay off, so their cost can be counted first.') }}</p>
        <p class="muted price-note">{{ t('AI is priced per million tokens, by the amount of text sent and received. One token is about 4 characters.') }}</p>
        <ul class="models">
          <li v-for="m in visible" :key="m.id" class="model" @click="onRowClick(m, $event)">
            <div class="model-id">
              <span class="mono">{{ m.id }}</span>
              <span class="price num">{{ m.priceSource === 'none' ? t('No price known yet') : t('{input} in · {output} out', { input: perMillion(m.inputPrice), output: perMillion(m.outputPrice) }) }}</span>
              <span v-if="rowError?.id === m.id" class="form-error" role="alert">{{ rowError.error.message }}</span>
            </div>
            <label class="switch-label">
              <span class="visually-hidden">{{ t('Allow {model}', { model: m.id }) }}</span>
              <input
                type="checkbox" class="switch" :checked="m.status === 'active'"
                :disabled="working === m.id || m.priceSource === 'none'" @change="onToggle(m)"
              >
            </label>
          </li>
          <li v-if="matching.length === 0"><GwEmpty :text="emptyText" /></li>
        </ul>
        <button v-if="matching.length > visible.length" type="button" class="card-link" @click="onShowMore">
          {{ t('Show {n} more of {rest}', { n: Math.min(ROWS_SHOWN, matching.length - visible.length), rest: count(matching.length - visible.length) }) }}
        </button>
      </template>

    </template>
    <GwEmpty v-else-if="!fetching && !fetchError" :text="t('No models are listed yet for {providers}.', { providers: providerNames })">
      <GwButton variant="outline" @click="onRefresh">{{ t('Try again') }}</GwButton>
    </GwEmpty>
  </div>
</template>

<style scoped>
.choices { display: grid; gap: 8px; }
.choice {
  display: flex; align-items: flex-start; gap: 12px; width: 100%; padding: 14px 16px; text-align: left; cursor: pointer;
  border: 1px solid var(--rule); border-radius: var(--radius-control); background: transparent; color: inherit; font: inherit;
}
.choices { margin: 0; padding: 0; border: 0; min-width: 0; }
.choice:hover:not(.busy) { border-color: var(--muted); }
/* selected state uses the ink-fill device (white in dark, black in light), not raw lime — lime
   stays reserved for the primary button, the chart line, the lead meter and the live dot. */
.choice.on { border-color: var(--selected-fill); }
.choice.busy { cursor: progress; }
.choice:has(input:focus-visible) { outline: 2px solid var(--accent); outline-offset: 2px; }
.dot { flex: none; width: 16px; height: 16px; margin-top: 2px; border: 1.5px solid var(--muted); border-radius: 50%; }
.choice.on .dot { border: 5px solid var(--selected-fill); }
.choice-text { display: grid; gap: 2px; }
.tag { margin-left: 6px; padding: 1px 6px; border-radius: var(--radius-chip); font-size: var(--fs-small); font-weight: 500; background: var(--highlight); color: var(--highlight-ink); }
.result { color: var(--muted); }
.list-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.search { width: min(240px, 100%); }
.search .input { height: var(--control-height); }
.models { display: grid; margin: 0; padding: 0; list-style: none; }
.model { display: flex; align-items: center; gap: 12px; min-height: 56px; padding: 8px 0; cursor: pointer; }
.price-note { font-size: var(--fs-small); }
.model + .model { border-top: 1px solid var(--rule); }
.model-id { display: grid; flex: 1; min-width: 0; gap: 2px; }
.model-id .mono { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.price { color: var(--muted); font-size: var(--fs-small); }
.switch-label { flex: none; display: flex; cursor: pointer; }
.switch-label .switch { margin: 0; }
@media (max-width: 640px) {
  .model { flex-wrap: wrap; }
  .model-id { flex-basis: calc(100% - 60px); }
}
</style>
