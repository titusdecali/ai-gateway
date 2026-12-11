<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { api, ApiError } from '../api'
import GwButton from '../components/GwButton.vue'
import GwField from '../components/GwField.vue'
import GwSelect, { type GwOption } from '../components/GwSelect.vue'
import GwShell from '../components/GwShell.vue'
import { count, DASH } from '../format'
import { dateTag, t } from '../i18n'
import { session } from '../session'
import { choice as theme, setTheme, type ThemeChoice } from '../theme'
import { toast } from '../toast'
import './config-pages.css'
import AddressPanel from './settings/AddressPanel.vue'
import EmailPanel from './settings/EmailPanel.vue'
import SsoPanel from './settings/SsoPanel.vue'
import { SENDER_NAME, type SettingsAnswer } from './settings/types'

// Settings. The screen's question: "How is this gateway set up?"
// The dashboard address, the email service, single sign-on, log retention (with its 32-day floor), and the
// theme. Each can be set here. A value set by the hosting shows as such and cannot be changed here.
// Nothing here shows a secret, only the last four characters of a saved one.
//
// Layout at 1440: settings rows of a 320px label column and the panel, 24px apart:
// 320 + 24 + 776 = 1120, the canvas width. On a phone the label stacks above its panel.

// Ten years, the gateway's own top limit (MAX_RETENTION_DAYS in routes-config.ts).
const MAX_RETENTION_DAYS = 3650
const DAY_MS = 86_400_000

const isAdmin = computed(() => session.state?.user?.role === 'admin')
const data = ref<SettingsAnswer | null>(null)
const loading = ref(true)
const loadError = ref<ApiError | null>(null)

const days = ref('')
const saving = ref(false)
const saveError = ref<ApiError | string | null>(null)
const savedDays = ref<number | null>(null)

const THEMES: { value: ThemeChoice; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
]

/** `quiet` refreshes after a change on the page without the loading skeleton, so open results stay. */
async function load(quiet = false) {
  if (!isAdmin.value) { loading.value = false; return }
  if (!quiet) loading.value = true
  loadError.value = null
  try {
    data.value = await api<SettingsAnswer>('/settings')
    days.value = String(data.value.retentionDays)
  } catch (e) {
    loadError.value = e instanceof ApiError ? e : new ApiError(0, 'unknown', t('The settings did not load.'), t('Try again.'))
  } finally {
    loading.value = false
  }
}
onMounted(() => { void load() })
onMounted(() => { if (isAdmin.value) void loadInsights() })

const senderText = computed(() => {
  const s = data.value?.email.sender
  return s ? (SENDER_NAME[s] ?? s) : t('None')
})

function onChanged() {
  void load(true)
}

const parsedDays = computed(() => {
  const n = Number(days.value.replace(/[,\s]/g, ''))
  return Number.isInteger(n) && n > 0 ? n : null
})
/** What the retention value produces: the oldest day still kept. */
const cutoffText = computed(() => {
  const n = parsedDays.value
  if (n === null) return t('Enter a whole number of days.')
  const d = new Date(Date.now() - n * DAY_MS)
  return t('Calls from before {date} are deleted.', { date: d.toLocaleDateString(dateTag(), { day: 'numeric', month: 'short', year: 'numeric' }) })
})

const finding = computed(() => {
  const d = data.value
  if (!isAdmin.value) return t('Only an admin can see how the gateway is set up. The theme is yours to pick.')
  if (!d) return t('Address, email, sign-in and log retention for this gateway.')
  const days = count(d.retentionDays)
  return d.email.works
    ? t('Alert emails go out through {sender}. Call logs are kept {days} days.', { sender: senderText.value, days })
    : t('Alert emails are not sent. Call logs are kept {days} days.', { days })
})

async function onSaveRetention() {
  savedDays.value = null
  saveError.value = null
  const min = data.value?.minRetentionDays ?? 32
  const n = parsedDays.value
  if (n === null || n < min || n > MAX_RETENTION_DAYS) {
    saveError.value = t('Enter a whole number from {min} to {max}.', { min, max: count(MAX_RETENTION_DAYS) })
    return
  }
  saving.value = true
  try {
    await api('/settings/retention', { method: 'PUT', body: { days: n } })
    if (data.value) data.value.retentionDays = n
    savedDays.value = n
    toast(t('Log retention saved'))
  } catch (e) {
    saveError.value = e instanceof ApiError ? e : t('The setting was not saved.')
  } finally {
    saving.value = false
  }
}

// ---- reports written by a model (insights) ----
interface Insights { enabled: boolean; model: string | null }
const AUTO = 'auto'
const insights = ref<Insights | null>(null)
const insightIds = ref<string[]>([])
const insightModels = computed<GwOption[]>(() => [{ value: AUTO, label: t('Automatic (fast and smart models)') }, ...insightIds.value.map((id) => ({ value: id, label: id }))])
const insightModel = ref(AUTO)
const insightBusy = ref(false)
const insightSaved = ref<Insights | null>(null)
const insightNote = computed(() => {
  const v = insightSaved.value
  if (!v) return ''
  return v.enabled ? t('On. Reports use {model}. Open one from the Overview page.', { model: v.model ?? t('fast and smart models') }) : t('Off. No report can be written.')
})
const insightError = ref<ApiError | null>(null)

async function loadInsights() {
  try {
    const [setting, list] = await Promise.all([api<Insights>('/insights'), api<{ models: { id: string }[] }>('/models', { query: { status: 'active' } })])
    insights.value = setting
    insightModel.value = setting.model ?? AUTO
    insightIds.value = list.models.map((m) => m.id)
  } catch (e) {
    insightError.value = e instanceof ApiError ? e : new ApiError(0, 'unknown', t('The report settings did not load.'), t('Try again.'))
  }
}

async function saveInsights(next: Insights) {
  insightBusy.value = true
  insightError.value = null
  insightSaved.value = null
  try {
    await api('/insights', { method: 'PUT', body: next })
    insights.value = next
    insightSaved.value = next
  } catch (e) {
    insightError.value = e instanceof ApiError ? e : new ApiError(0, 'unknown', t('The change was not saved.'), t('Try again.'))
    insightModel.value = insights.value?.model ?? AUTO
  } finally {
    insightBusy.value = false
  }
}

async function onInsightsToggle(e: Event) {
  const box = e.currentTarget as HTMLInputElement
  if (!insights.value) return
  await saveInsights({ ...insights.value, enabled: box.checked })
  // A refused change leaves the switch where the gateway has it.
  box.checked = insights.value.enabled
}

function onInsightModel(value: string) {
  insightModel.value = value
  if (insights.value) void saveInsights({ ...insights.value, model: value === AUTO ? null : value })
}

// The sentence is translated whole, then split where the app name goes, so the name can be set in the mono face.
const NAME_MARK = '\u0000'
const insightsText = computed(() => {
  const parts = t('The "Generate report" button on the Overview page, and the questions under it. Each answer is a call the gateway pays for, logged under {namespace}. It sends the page\'s numbers and names (apps, people, agents, models) to the model\'s provider. It never sends prompt or answer text.', { namespace: NAME_MARK }).split(NAME_MARK)
  return [parts[0] ?? '', parts.slice(1).join('')]
})

function onTheme(choice: ThemeChoice) {
  setTheme(choice)
}

function onRetry() {
  void load()
}
</script>

<template>
  <GwShell>
    <div class="cfg">
    <header class="title-row">
      <div>
        <h1>{{ t('Settings') }}</h1>
        <p class="sub">{{ finding }}</p>
      </div>
    </header>

    <div v-if="loadError" class="panel block-error" role="alert">
      <p><span class="err-dot" aria-hidden="true" />{{ loadError.message }} <span class="muted">{{ loadError.fix }}</span></p>
      <button type="button" class="card-link" @click="onRetry">{{ t('Retry') }}</button>
    </div>

    <div class="settings">
      <template v-if="isAdmin && !loadError">
        <section class="settings-row" aria-labelledby="s-address">
          <div class="label-col">
            <h2 id="s-address">{{ t('Dashboard address') }}</h2>
            <p>{{ t('Links in alert emails open this address. Single sign-on sends people back to it.') }}</p>
          </div>
          <div v-if="loading || !data" class="panel kv"><span class="skeleton line" /></div>
          <AddressPanel v-else :address="data.address" @changed="onChanged" />
        </section>

        <section class="settings-row" aria-labelledby="s-email">
          <div class="label-col">
            <h2 id="s-email">{{ t('Email') }}</h2>
            <p>{{ t('Alert emails and sign-in codes go out through an email service. Without one, alerts show only on the Alerts page.') }}</p>
          </div>
          <div v-if="loading || !data" class="panel kv"><span class="skeleton line" /></div>
          <EmailPanel v-else :email="data.email" @changed="onChanged" />
        </section>

        <section class="settings-row" aria-labelledby="s-sso">
          <div class="label-col">
            <h2 id="s-sso">{{ t('Single sign-on') }}</h2>
            <p>{{ t('Let people sign in with their Google, Microsoft, or Okta work account. Turning this on does not turn off email and password sign-in.') }}</p>
          </div>
          <div v-if="loading || !data" class="panel kv"><span class="skeleton line" /></div>
          <SsoPanel v-else :sso="data.sso" :address-known="data.address.value !== null" @changed="onChanged" />
        </section>

        <section class="settings-row" aria-labelledby="s-retention">
          <div class="label-col">
            <h2 id="s-retention">{{ t('Log retention') }}</h2>
            <p>{{ t('Call logs older than this are deleted once a day.') }}</p>
          </div>
          <form class="panel form" novalidate @submit.prevent="onSaveRetention">
            <GwField
              :label="t('Keep call logs for')"
              :hint="t('From {min} to {max} days. A month\'s spending limit and the unusual-usage check need {min} days of calls.', { min: data?.minRetentionDays ?? 32, max: count(MAX_RETENTION_DAYS) })"
              :error="saveError"
            >
              <template #default="{ id, describedBy, invalid }">
                <div class="with-unit">
                  <input :id="id" v-model="days" class="input num" inputmode="numeric" autocomplete="off" :disabled="loading" :aria-describedby="describedBy" :aria-invalid="invalid" />
                  <span class="unit">{{ t('days') }}</span>
                </div>
              </template>
            </GwField>
            <div class="form-foot">
              <p class="result" aria-live="polite">{{ savedDays !== null ? t('Saved. Call logs are kept {days} days.', { days: count(savedDays) }) : (loading ? DASH : cutoffText) }}</p>
              <GwButton variant="primary" type="submit" :busy="saving" :disabled="loading">{{ t('Save') }}</GwButton>
            </div>
          </form>
        </section>
      </template>

      <section v-if="isAdmin" class="settings-row" aria-labelledby="s-insights">
        <div class="label-col">
          <h2 id="s-insights">{{ t('Reports written by a model') }}</h2>
          <p>{{ insightsText[0] }}<code class="mono">gateway.insights</code>{{ insightsText[1] }}</p>
        </div>
        <div class="panel kv">
          <div class="kv-row">
            <span class="k" id="insights-label">{{ t('Reports') }}</span>
            <input type="checkbox" role="switch" class="switch" aria-labelledby="insights-label" :checked="insights?.enabled ?? false" :disabled="!insights || insightBusy" @change="onInsightsToggle" />
          </div>
          <div class="kv-row">
            <span class="k" id="insights-model-label">{{ t('Model') }}</span>
            <GwSelect :model-value="insightModel" :options="insightModels" aria-labelledby="insights-model-label" :disabled="!insights || insightBusy" @update:model-value="onInsightModel" />
          </div>
          <p class="result" aria-live="polite">{{ insightNote }}<span v-if="insightError" class="bad">{{ insightError.message }} {{ insightError.fix }}</span></p>
        </div>
      </section>

      <section class="settings-row" aria-labelledby="s-theme">
        <div class="label-col">
          <h2 id="s-theme">{{ t('Theme') }}</h2>
          <p>{{ t('Kept in this browser. It is the only thing the dashboard stores here.') }}</p>
        </div>
        <div class="panel kv">
          <div class="kv-row">
            <span class="k" id="theme-label">{{ t('Appearance') }}</span>
            <div class="segmented" role="group" aria-labelledby="theme-label">
              <button v-for="th in THEMES" :key="th.value" type="button" :aria-pressed="theme === th.value" @click="onTheme(th.value)">{{ t(th.label) }}</button>
            </div>
          </div>
        </div>
      </section>
    </div>
    </div>
  </GwShell>
</template>

<style scoped>
.settings { display: grid; }
.with-unit { display: flex; align-items: center; gap: 8px; }
.with-unit .input { width: 120px; text-align: right; }
.unit { color: var(--muted); }
.form { display: grid; gap: 16px; }
.form-foot { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
.result { color: var(--muted); }
.label-col .mono { font-family: var(--font-mono); font-size: 0.95em; }
.result .bad { color: var(--negative); }
.kv .result { padding-top: 10px; min-height: 30px; }
</style>
