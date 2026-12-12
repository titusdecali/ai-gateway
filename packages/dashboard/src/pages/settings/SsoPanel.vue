<script setup lang="ts">
import { computed, ref } from 'vue'
import { api, ApiError } from '../../api'
import GwButton from '../../components/GwButton.vue'
import GwCopy from '../../components/GwCopy.vue'
import GwField from '../../components/GwField.vue'
import { t } from '../../i18n'
import { toast } from '../../toast'
import { SSO_NAME, type SsoInfo, type SsoProvider } from './types'

// Single sign-on: one row per provider. "Set up" opens the steps for that provider, with a direct link to
// the provider's console and the return address to paste there. Only one provider is open at a time.
const props = defineProps<{ sso: SsoInfo[]; addressKnown: boolean }>()
const emit = defineEmits<{ changed: [] }>()

const CONSOLE: Record<SsoProvider, string> = {
  google: 'https://console.cloud.google.com/auth/clients',
  microsoft: 'https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade',
  okta: 'https://login.okta.com/',
}

const open = ref<SsoProvider | null>(null)
const clientId = ref('')
const secret = ref('')
const tenant = ref('')
const domain = ref('')
const busy = ref(false)
// Turning a provider off asks once more, like every other remove on the dashboard.
const confirmingOff = ref(false)
const error = ref<ApiError | null>(null)
const missing = ref<Record<'clientId' | 'secret' | 'tenant' | 'domain', string | null>>({ clientId: null, secret: null, tenant: null, domain: null })

const current = computed(() => props.sso.find((s) => s.provider === open.value) ?? null)
const keepsSecret = computed(() => current.value?.secretLast4 != null)
// The page shows one main button at a time: Save turns main once every field it needs has text.
const filled = computed(() => clientId.value.trim() !== '' && (secret.value.trim() !== '' || keepsSecret.value)
  && (open.value !== 'microsoft' || tenant.value.trim() !== '') && (open.value !== 'okta' || domain.value.trim() !== ''))

function statusText(s: SsoInfo): string {
  if (s.fromServer) return t('On, set by your hosting')
  return s.on ? t('On') : t('Off')
}

function onOpen(s: SsoInfo) {
  open.value = s.provider
  clientId.value = s.clientId ?? ''
  tenant.value = s.tenant ?? ''
  domain.value = s.domain ?? ''
  secret.value = ''
  error.value = null
  confirmingOff.value = false
  missing.value = { clientId: null, secret: null, tenant: null, domain: null }
}

function onAskOff() {
  confirmingOff.value = true
}

function onKeep() {
  confirmingOff.value = false
}

function onClose() {
  open.value = null
}

async function onSave() {
  const p = open.value
  if (!p) return
  missing.value = {
    clientId: clientId.value.trim() ? null : t('Paste the client ID.'),
    secret: secret.value.trim() || keepsSecret.value ? null : t('Paste the client secret.'),
    tenant: p === 'microsoft' && !tenant.value.trim() ? t('Paste the tenant ID.') : null,
    domain: p === 'okta' && !domain.value.trim() ? t('Enter your Okta domain.') : null,
  }
  if (Object.values(missing.value).some((m) => m !== null)) return
  busy.value = true
  error.value = null
  try {
    const body: Record<string, string> = { clientId: clientId.value.trim(), secret: secret.value.trim() }
    if (p === 'microsoft') body.tenant = tenant.value.trim()
    if (p === 'okta') body.domain = domain.value.trim()
    await api(`/settings/sso/${p}`, { method: 'PUT', body })
    open.value = null
    toast(t('{provider} sign-in is on. Only people you added under Access, then People, can use it.', { provider: SSO_NAME[p] }))
    emit('changed')
  } catch (e) {
    error.value = e instanceof ApiError ? e : new ApiError(0, 'unknown', t('It was not saved.'), t('Try again.'))
  } finally {
    busy.value = false
  }
}

async function onTurnOff() {
  const p = open.value
  if (!p) return
  busy.value = true
  try {
    await api(`/settings/sso/${p}`, { method: 'DELETE' })
    open.value = null
    toast(t('{provider} sign-in is off', { provider: SSO_NAME[p] }))
    emit('changed')
  } catch (e) {
    error.value = e instanceof ApiError ? e : null
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="panel kv">
    <p v-if="!addressKnown" class="callout" role="status">{{ t('Save the dashboard address first, at the bottom of this page. Each provider needs it.') }}</p>
    <template v-for="s in sso" :key="s.provider">
      <div class="kv-row">
        <span class="k">{{ SSO_NAME[s.provider] }}</span>
        <span class="row-end">
          <span class="v" :class="{ muted: !s.on }">{{ statusText(s) }}</span>
          <button v-if="!s.fromServer && open !== s.provider" type="button" class="card-link" :disabled="!addressKnown" @click="onOpen(s)">{{ s.on ? t('Change') : t('Set up') }}</button>
        </span>
      </div>

      <form v-if="open === s.provider && current" class="setup" novalidate @submit.prevent="onSave">
        <ol class="steps">
          <template v-if="s.provider === 'google'">
            <li><a :href="CONSOLE.google" target="_blank" rel="noopener noreferrer">{{ t('Open Google Auth Platform clients') }}</a>. {{ t('Press "Create client". Pick "Web application" as the type.') }}</li>
            <li>{{ t('Under "Authorized redirect URIs", add this address:') }}</li>
          </template>
          <template v-else-if="s.provider === 'microsoft'">
            <li><a :href="CONSOLE.microsoft" target="_blank" rel="noopener noreferrer">{{ t('Open App registrations in Microsoft Entra') }}</a>. {{ t('Press "New registration".') }}</li>
            <li>{{ t('Under "Redirect URI", pick "Web" and paste this address:') }}</li>
          </template>
          <template v-else>
            <li><a :href="CONSOLE.okta" target="_blank" rel="noopener noreferrer">{{ t('Open the Okta Admin Console') }}</a>. {{ t('Go to Applications, press "Create App Integration", and pick "OIDC - OpenID Connect" and "Web Application".') }}</li>
            <li>{{ t('Under "Sign-in redirect URIs", paste this address:') }}</li>
          </template>
        </ol>
        <div class="return">
          <code>{{ current.returnAddress }}</code>
          <GwCopy :text="current.returnAddress ?? ''" :label="t('Copy address')" />
        </div>
        <ol class="steps" :start="3">
          <template v-if="s.provider === 'microsoft'">
            <li>{{ t('In "Token configuration", add the optional ID claims "email" and "xms_edov". The gateway uses them to check that the email address is real.') }}</li>
            <li>{{ t('In "Certificates & secrets", make a new client secret and copy its Value.') }}</li>
            <li>{{ t('Paste the two IDs from the app\'s Overview page and the secret below.') }}</li>
          </template>
          <li v-else>{{ t('Paste the client ID and client secret {provider} shows you.', { provider: SSO_NAME[s.provider] }) }}</li>
        </ol>

        <GwField v-if="s.provider === 'microsoft'" v-slot="{ id, describedBy, invalid }" :label="t('Directory (tenant) ID')" :error="missing.tenant">
          <input :id="id" v-model="tenant" class="input code" type="text" autocomplete="off" spellcheck="false" :aria-describedby="describedBy" :aria-invalid="invalid">
        </GwField>
        <GwField v-if="s.provider === 'okta'" v-slot="{ id, describedBy, invalid }" :label="t('Okta domain')" :hint="t('Like dev-123456.okta.com. It is in the top right of the Admin Console.')" :error="missing.domain">
          <input :id="id" v-model="domain" class="input code" type="text" autocomplete="off" spellcheck="false" :aria-describedby="describedBy" :aria-invalid="invalid">
        </GwField>
        <GwField v-slot="{ id, describedBy, invalid }" :label="s.provider === 'microsoft' ? t('Application (client) ID') : t('Client ID')" :error="missing.clientId">
          <input :id="id" v-model="clientId" class="input code" type="text" autocomplete="off" spellcheck="false" :aria-describedby="describedBy" :aria-invalid="invalid">
        </GwField>
        <GwField
          v-slot="{ id, describedBy, invalid }" :label="t('Client secret')" :error="missing.secret"
          :hint="keepsSecret ? t('Leave it empty to keep the saved secret (ending {last4}).', { last4: current.secretLast4 ?? '' }) : t('The gateway keeps it encrypted and never shows it again.')"
        >
          <input :id="id" v-model="secret" class="input code" type="password" autocomplete="off" spellcheck="false" :aria-describedby="describedBy" :aria-invalid="invalid">
        </GwField>
        <p class="muted">{{ t('Only people you added can sign in.') }} <RouterLink class="card-link" to="/access?tab=people">{{ t('Add people') }}</RouterLink></p>
        <p v-if="error" class="form-error" role="alert">{{ error.message }} <span>{{ error.fix }}</span></p>
        <div class="actions">
          <GwButton :variant="filled ? 'primary' : 'outline'" type="submit" :busy="busy">{{ t('Save and turn on') }}</GwButton>
          <GwButton variant="ghost" @click="onClose">{{ t('Cancel') }}</GwButton>
          <GwButton v-if="s.on && !confirmingOff" variant="danger" :disabled="busy" @click="onAskOff">{{ t('Turn off') }}</GwButton>
        </div>
        <div v-if="s.on && confirmingOff" class="confirm">
          <p>{{ t('The {provider} button leaves the sign-in page. People can still sign in with email. To turn it back on, paste the client ID and secret again.', { provider: SSO_NAME[s.provider] }) }}</p>
          <div class="actions">
            <GwButton variant="danger" :busy="busy" @click="onTurnOff">{{ t('Yes, turn off {provider} sign-in', { provider: SSO_NAME[s.provider] }) }}</GwButton>
            <GwButton variant="ghost" :disabled="busy" @click="onKeep">{{ t('Keep it') }}</GwButton>
          </div>
        </div>
      </form>
    </template>
  </div>
</template>

<style scoped>
.row-end { display: flex; align-items: center; gap: 12px; }
.setup { display: grid; gap: 14px; padding: 14px 0 18px; border-bottom: 1px solid var(--border); }
.steps { display: grid; gap: 6px; margin: 0; padding-left: 22px; list-style: decimal; }
.steps li::marker { color: var(--muted); }
.steps a { color: var(--text); text-decoration: underline; text-underline-offset: 2px; }
.return { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.return code { font-family: var(--font-mono); font-size: var(--fs-small); padding: 6px 8px; border-radius: var(--radius-control); background: var(--raised); overflow-wrap: anywhere; }
.actions { display: flex; flex-wrap: wrap; gap: 8px; }
.confirm { display: grid; gap: 10px; }
.form-error { color: var(--negative); }
.form-error span { color: var(--muted); }
</style>
