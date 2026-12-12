<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { api, ApiError } from '../../api'
import GwButton from '../../components/GwButton.vue'
import GwField from '../../components/GwField.vue'
import { t } from '../../i18n'
import { toast } from '../../toast'
import { SENDER_NAME, type EmailInfo, type EmailService } from './types'

// The email service for alert emails and sign-in codes. One form: pick a service, paste its key, give a From
// address. One button saves it and sends a test email to the signed-in admin, so they see it work right away.
const props = defineProps<{ email: EmailInfo }>()
const emit = defineEmits<{ changed: [] }>()

const SERVICES: { value: EmailService; label: string }[] = [
  { value: 'resend', label: 'Resend' },
  { value: 'postmark', label: 'Postmark' },
]
// Where each service makes the key. Opened in a new tab.
const KEY_PAGE: Record<EmailService, string> = {
  resend: 'https://resend.com/api-keys',
  postmark: 'https://account.postmarkapp.com/servers',
}

const isSet = computed(() => props.email.fromServer || props.email.service !== null)
const editing = ref(!isSet.value)
watch(isSet, (v) => { if (!v) editing.value = true })

const service = ref<EmailService>(props.email.service ?? 'resend')
const key = ref('')
const from = ref(props.email.from ?? '')
const busy = ref(false)
const testing = ref(false)
// Removing asks once more, like every other remove on the dashboard.
const confirmingRemove = ref(false)
const error = ref<ApiError | null>(null)
const missing = ref<{ key: string | null; from: string | null }>({ key: null, from: null })
// The last test email: where it went, or why it failed.
const sentTo = ref<string | null>(null)
const testError = ref<ApiError | null>(null)

// The saved key is kept when the box is left empty, but only for the same service.
const keepsKey = computed(() => props.email.service === service.value && props.email.keyLast4 !== null)
const keyHint = computed(() => keepsKey.value
  ? t('Leave it empty to keep the saved key (ending {last4}).', { last4: props.email.keyLast4 ?? '' })
  : t('The gateway keeps it encrypted and never shows it again.'))
const fromHint = computed(() => service.value === 'resend'
  ? t('Use an address on a domain you added to Resend. To try it first, use onboarding@resend.dev. Resend then delivers only to the email of your Resend account.')
  : t('Use an address you confirmed in Postmark under Sender signatures.'))
const keySteps = computed(() => service.value === 'resend'
  ? t('Sign in to Resend, press "Create API Key", and copy the key.')
  : t('Open a server in Postmark, then the "API Tokens" tab, and copy the Server API token.'))
// The page shows one main button at a time: this one turns main once the form can be saved.
const filled = computed(() => (key.value.trim() !== '' || keepsKey.value) && from.value.trim() !== '')
const serviceName = computed(() => SENDER_NAME[props.email.sender ?? ''] ?? props.email.sender ?? '')

function onService(v: EmailService) {
  service.value = v
  missing.value.key = null
}

function onEdit() {
  service.value = props.email.service ?? 'resend'
  from.value = props.email.from ?? ''
  key.value = ''
  error.value = null
  editing.value = true
}

function onCancel() {
  editing.value = false
}

async function sendTest() {
  testing.value = true
  testError.value = null
  sentTo.value = null
  try {
    const res = await api<{ to: string }>('/settings/email/test', { method: 'POST', body: {} })
    sentTo.value = res.to
  } catch (e) {
    testError.value = e instanceof ApiError ? e : new ApiError(0, 'unknown', t('The test email was not sent.'), t('Try again.'))
  } finally {
    testing.value = false
  }
}

async function onSave() {
  missing.value = {
    key: key.value.trim() || keepsKey.value ? null : t('Paste the key.'),
    from: from.value.trim() ? null : t('Enter the From address.'),
  }
  if (missing.value.key || missing.value.from) return
  busy.value = true
  error.value = null
  try {
    await api('/settings/email', { method: 'PUT', body: { service: service.value, from: from.value.trim(), key: key.value.trim() } })
    key.value = ''
    editing.value = false
    toast(t('Email service saved'))
    emit('changed')
    await sendTest()
  } catch (e) {
    error.value = e instanceof ApiError ? e : new ApiError(0, 'unknown', t('The email service was not saved.'), t('Try again.'))
  } finally {
    busy.value = false
  }
}

async function onTest() {
  await sendTest()
}

function onAskRemove() {
  confirmingRemove.value = true
}

function onKeep() {
  confirmingRemove.value = false
}

async function onRemove() {
  busy.value = true
  try {
    await api('/settings/email', { method: 'DELETE' })
    sentTo.value = null
    testError.value = null
    confirmingRemove.value = false
    toast(t('Email service removed'))
    emit('changed')
  } catch (e) {
    error.value = e instanceof ApiError ? e : null
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <form v-if="editing && !email.fromServer" class="panel form" novalidate @submit.prevent="onSave">
    <div class="field">
      <span id="email-service-label" class="label">{{ t('Email service') }}</span>
      <div class="segmented" role="group" aria-labelledby="email-service-label">
        <button v-for="s in SERVICES" :key="s.value" type="button" :aria-pressed="service === s.value" @click="onService(s.value)">{{ s.label }}</button>
      </div>
    </div>
    <p class="hint-line">
      <a :href="KEY_PAGE[service]" target="_blank" rel="noopener noreferrer">{{ t('Get a key from {service}', { service: service === 'resend' ? 'Resend' : 'Postmark' }) }}</a>
      <span class="muted">{{ keySteps }}</span>
    </p>
    <GwField v-slot="{ id, describedBy, invalid }" :label="t('Key')" :hint="keyHint" :error="missing.key">
      <input :id="id" v-model="key" class="input code" type="password" autocomplete="off" spellcheck="false" :aria-describedby="describedBy" :aria-invalid="invalid">
    </GwField>
    <GwField v-slot="{ id, describedBy, invalid }" :label="t('From address')" :hint="fromHint" :error="missing.from">
      <input :id="id" v-model="from" class="input" type="email" inputmode="email" autocomplete="off" spellcheck="false" placeholder="alerts@yourcompany.com" :aria-describedby="describedBy" :aria-invalid="invalid">
    </GwField>
    <p v-if="error" class="form-error" role="alert">{{ error.message }} <span>{{ error.fix }}</span></p>
    <div class="actions">
      <GwButton :variant="filled ? 'primary' : 'outline'" type="submit" :busy="busy">{{ t('Save and send a test email') }}</GwButton>
      <GwButton v-if="isSet" variant="ghost" @click="onCancel">{{ t('Cancel') }}</GwButton>
    </div>
  </form>

  <div v-else class="panel kv">
    <dl class="kv-list">
      <div class="kv-row">
        <dt class="k">{{ t('Email service') }}</dt>
        <dd class="v">{{ serviceName }}</dd>
      </div>
      <div class="kv-row">
        <dt class="k">{{ t('From address') }}</dt>
        <dd class="v" :class="{ muted: !email.from }">{{ email.from ?? t('Not set') }}</dd>
      </div>
      <div v-if="email.keyLast4" class="kv-row">
        <dt class="k">{{ t('Key') }}</dt>
        <dd class="v mono">•••• {{ email.keyLast4 }}</dd>
      </div>
    </dl>
    <p v-if="sentTo" class="result ok" role="status">{{ t('A test email went to {to}. Check your inbox, and the spam folder if it is not there.', { to: sentTo }) }}</p>
    <p v-else-if="testError" class="result bad" role="alert">{{ testError.message }} {{ testError.fix }}</p>
    <p v-else-if="email.fromServer" class="note">{{ email.works ? t('Set by your hosting. Change it there.') : t('Set by your hosting, but the From address is missing there, so no email goes out.') }}</p>
    <div class="actions">
      <GwButton v-if="email.works" :busy="testing" @click="onTest">{{ t('Send a test email') }}</GwButton>
      <GwButton v-if="!email.fromServer" variant="ghost" @click="onEdit">{{ t('Change') }}</GwButton>
      <GwButton v-if="!email.fromServer && !confirmingRemove" variant="danger" :disabled="busy" @click="onAskRemove">{{ t('Remove') }}</GwButton>
    </div>
    <div v-if="confirmingRemove" class="confirm">
      <p>{{ t('Alert emails and sign-in codes stop going out. Alerts still show on the Alerts page.') }}</p>
      <div class="actions">
        <GwButton variant="danger" :busy="busy" @click="onRemove">{{ t('Yes, remove the email service') }}</GwButton>
        <GwButton variant="ghost" :disabled="busy" @click="onKeep">{{ t('Keep it') }}</GwButton>
      </div>
    </div>
  </div>
</template>

<style scoped>
.form { display: grid; gap: 16px; }
.field { display: grid; gap: 6px; }
.label { font-weight: 500; }
.segmented { width: fit-content; }
.hint-line { display: grid; gap: 2px; font-size: var(--fs-small); }
.hint-line a { color: var(--text); text-decoration: underline; text-underline-offset: 2px; width: fit-content; }
.actions { display: flex; flex-wrap: wrap; gap: 8px; padding-top: 12px; }
.mono { font-family: var(--font-mono); }
.confirm { display: grid; gap: 4px; padding-top: 12px; }
.result { padding-top: 10px; }
/* "A test email went to…": plain ink, not green (A/DIRECTION.md §13, no --positive token). */
.result.ok { color: var(--text); }
.result.bad { color: var(--negative); }
.form-error { color: var(--negative); }
.form-error span { color: var(--muted); }
</style>
