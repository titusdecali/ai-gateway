<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { api, ApiError } from '../api'
import GwButton from '../components/GwButton.vue'
import GwField from '../components/GwField.vue'
import GwShell from '../components/GwShell.vue'
import { count, DASH } from '../format'
import { session } from '../session'
import { setTheme, themeChoice, type ThemeChoice } from '../theme'
import { toast } from '../toast'
import './config-pages.css'

// Settings. The screen's question: "How is this gateway set up?"
// Facts read from the gateway (address, email sender, sign-in), the one gateway setting kept here
// (log retention, with its 32-day floor), and the theme. Nothing here shows a secret: the gateway
// answers with names and yes or no, never a key.
//
// Layout at 1440: settings rows of a 320px label column and the panel, 24px apart:
// 320 + 24 + 776 = 1120, the canvas width. On a phone the label stacks above its panel.

interface SettingsAnswer {
  retentionDays: number
  minRetentionDays: number
  email: { sender: string | null; fromSet: boolean }
  publicUrl: string | null
  oidc: string[]
}

// Ten years, the gateway's own top limit (MAX_RETENTION_DAYS in routes-config.ts).
const MAX_RETENTION_DAYS = 3650
const DAY_MS = 86_400_000

const SENDER_NAME: Record<string, string> = { resend: 'Resend', postmark: 'Postmark', smtp: 'SMTP', ses: 'Amazon SES' }
const OIDC_NAME: Record<string, string> = { google: 'Google', microsoft: 'Microsoft', okta: 'Okta' }

const isAdmin = computed(() => session.state?.user?.role === 'admin')
const data = ref<SettingsAnswer | null>(null)
const loading = ref(true)
const loadError = ref<ApiError | null>(null)

const days = ref('')
const saving = ref(false)
const saveError = ref<ApiError | string | null>(null)
const saved = ref('')
const theme = ref<ThemeChoice>(themeChoice())

const THEMES: { value: ThemeChoice; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
]

async function load() {
  if (!isAdmin.value) { loading.value = false; return }
  loading.value = true
  loadError.value = null
  try {
    data.value = await api<SettingsAnswer>('/settings')
    days.value = String(data.value.retentionDays)
  } catch (e) {
    loadError.value = e instanceof ApiError ? e : new ApiError(0, 'unknown', 'The settings did not load.', 'Try again.')
  } finally {
    loading.value = false
  }
}
onMounted(load)

const senderText = computed(() => {
  const s = data.value?.email.sender
  return s ? (SENDER_NAME[s] ?? s) : 'None'
})
const emailWorks = computed(() => !!data.value?.email.sender && !!data.value.email.fromSet)
const emailNote = computed(() => {
  const d = data.value
  if (!d) return ''
  if (emailWorks.value) return 'Alert emails and sign-in codes go out through this sender.'
  if (d.email.sender) return 'EMAIL_FROM is not set, so alerts are recorded without email and sign-in codes are printed in the server log.'
  return 'No sender is set up, so alerts are recorded without email and sign-in codes are printed in the server log.'
})
const providers = computed(() => (data.value?.oidc ?? []).map((p) => OIDC_NAME[p] ?? p))
const emailSignIn = computed(() => session.state?.signIn.email ?? true)

const parsedDays = computed(() => {
  const n = Number(days.value.replace(/[,\s]/g, ''))
  return Number.isInteger(n) && n > 0 ? n : null
})
/** What the retention value produces: the oldest day still kept. */
const cutoffText = computed(() => {
  const n = parsedDays.value
  if (n === null) return 'Enter a whole number of days.'
  const d = new Date(Date.now() - n * DAY_MS)
  return `Calls from before ${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })} are deleted.`
})

const finding = computed(() => {
  const d = data.value
  if (!isAdmin.value) return 'Only an admin can see how the gateway is set up. The theme is yours to pick.'
  if (!d) return 'Address, email, sign-in and log retention for this gateway.'
  const mail = emailWorks.value ? `Alert emails go out through ${senderText.value}` : 'Alert emails are not sent'
  return `${mail}. Call logs are kept ${count(d.retentionDays)} days.`
})

async function onSaveRetention() {
  saved.value = ''
  saveError.value = null
  const min = data.value?.minRetentionDays ?? 32
  const n = parsedDays.value
  if (n === null || n < min || n > MAX_RETENTION_DAYS) {
    saveError.value = `Enter a whole number from ${min} to ${count(MAX_RETENTION_DAYS)}.`
    return
  }
  saving.value = true
  try {
    await api('/settings/retention', { method: 'PUT', body: { days: n } })
    if (data.value) data.value.retentionDays = n
    saved.value = `Saved. Call logs are kept ${count(n)} days.`
    toast('Log retention saved')
  } catch (e) {
    saveError.value = e instanceof ApiError ? e : 'The setting was not saved.'
  } finally {
    saving.value = false
  }
}

function onTheme(choice: ThemeChoice) {
  theme.value = choice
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
        <h1>Settings</h1>
        <p class="sub">{{ finding }}</p>
      </div>
    </header>

    <div v-if="loadError" class="panel block-error" role="alert">
      <p><span class="err-dot" aria-hidden="true" />{{ loadError.message }} <span class="muted">{{ loadError.fix }}</span></p>
      <button type="button" class="card-link" @click="onRetry">Retry</button>
    </div>

    <div class="settings">
      <template v-if="isAdmin && !loadError">
        <section class="settings-row" aria-labelledby="s-gateway">
          <div class="label-col">
            <h2 id="s-gateway">This gateway</h2>
            <p>Read from the server’s environment when it starts. Change them there. Keys and passwords never show here.</p>
          </div>
          <div class="panel kv">
            <dl class="kv-list">
            <div class="kv-row">
              <dt class="k">Public URL</dt>
              <dd v-if="loading" class="v"><span class="skeleton line" /></dd>
              <dd v-else-if="data?.publicUrl" class="v">{{ data.publicUrl }}</dd>
              <dd v-else class="v muted">Not set</dd>
            </div>
            <div class="kv-row">
              <dt class="k">Email sender</dt>
              <dd v-if="loading" class="v"><span class="skeleton line" /></dd>
              <dd v-else class="v" :class="{ muted: !data?.email.sender }">{{ senderText }}</dd>
            </div>
            <div class="kv-row">
              <dt class="k">From address</dt>
              <dd v-if="loading" class="v"><span class="skeleton line" /></dd>
              <dd v-else class="v" :class="{ muted: !data?.email.fromSet }">{{ data?.email.fromSet ? 'Set' : 'Not set' }}</dd>
            </div>
            <div class="kv-row">
              <dt class="k">Sign-in by email code</dt>
              <dd v-if="loading" class="v"><span class="skeleton line" /></dd>
              <dd v-else class="v">{{ emailSignIn ? 'On' : 'Off' }}</dd>
            </div>
            <div class="kv-row">
              <dt class="k">Single sign-on</dt>
              <dd v-if="loading" class="v"><span class="skeleton line" /></dd>
              <dd v-else-if="providers.length" class="v">{{ providers.join(', ') }}</dd>
              <dd v-else class="v muted">None set up</dd>
            </div>
            </dl>
            <div v-if="!loading && data" class="note">
              <p>{{ emailNote }}</p>
              <p v-if="!data.publicUrl">Without PUBLIC_URL, alert emails carry no link to the dashboard and single sign-on is off.</p>
            </div>
          </div>
        </section>

        <section class="settings-row" aria-labelledby="s-retention">
          <div class="label-col">
            <h2 id="s-retention">Log retention</h2>
            <p>Call logs older than this are deleted once a day.</p>
          </div>
          <form class="panel form" novalidate @submit.prevent="onSaveRetention">
            <GwField
              label="Keep call logs for"
              :hint="`From ${data?.minRetentionDays ?? 32} to ${count(MAX_RETENTION_DAYS)} days. A month cap and the unusual-usage check need ${data?.minRetentionDays ?? 32} days of calls.`"
              :error="saveError"
            >
              <template #default="{ id, describedBy, invalid }">
                <div class="with-unit">
                  <input :id="id" v-model="days" class="input num" inputmode="numeric" autocomplete="off" :disabled="loading" :aria-describedby="describedBy" :aria-invalid="invalid" />
                  <span class="unit">days</span>
                </div>
              </template>
            </GwField>
            <div class="form-foot">
              <p class="result" aria-live="polite">{{ saved || (loading ? DASH : cutoffText) }}</p>
              <GwButton variant="primary" type="submit" :busy="saving" :disabled="loading">Save</GwButton>
            </div>
          </form>
        </section>
      </template>

      <section class="settings-row" aria-labelledby="s-theme">
        <div class="label-col">
          <h2 id="s-theme">Theme</h2>
          <p>Kept in this browser. It is the only thing the dashboard stores here.</p>
        </div>
        <div class="panel kv">
          <div class="kv-row">
            <span class="k" id="theme-label">Appearance</span>
            <div class="segmented" role="group" aria-labelledby="theme-label">
              <button v-for="t in THEMES" :key="t.value" type="button" :aria-pressed="theme === t.value" @click="onTheme(t.value)">{{ t.label }}</button>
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
</style>
