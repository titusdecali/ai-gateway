<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { api, ApiError, API_BASE } from '../api'
import GwButton from '../components/GwButton.vue'
import GwField from '../components/GwField.vue'
import GwShell from '../components/GwShell.vue'
import { t } from '../i18n'
import { refreshState, session } from '../session'
import { SSO_NAME } from './settings/types'

// Sign-in. The screen's question: "How do I get in?"
// Password is the default method. A person can switch to email code or OIDC instead.
// The code lives in this component only, and is cleared once it is used.

const route = useRoute()
const router = useRouter()

const stage = ref<'password' | 'email' | 'code'>('password')
const email = ref('')
const password = ref('')
const code = ref('')
const busy = ref(false)
const emailError = ref<ApiError | null>(null)
const passwordError = ref<ApiError | null>(null)
const codeError = ref<ApiError | null>(null)
const loadError = ref<ApiError | null>(null)
const resent = ref(false)
const codeInput = ref<HTMLInputElement | null>(null)

const state = computed(() => session.state)
const delivery = computed(() => state.value?.signIn.emailDelivery ?? false)
const oidc = computed(() => state.value?.signIn.oidc ?? [])
// How the code arrives is the answer to this screen's question, so it is the line under the title.
const deliveryLine = computed(() => (delivery.value
  ? t('Enter the email address an admin added for you. We email you a one-time code.')
  : t('Enter the email address an admin added for you. Email is not set up on this gateway, so the code is printed in the server log.')))

// The gateway sends a fixed code here after a failed provider sign-in. Each gets a plain sentence.
const SIGNIN_ERRORS: Record<string, string> = {
  not_invited: 'This account has no access to this gateway. Ask an admin to invite your email address.',
  email_not_verified: 'Your sign-in provider has not confirmed your email address. Confirm it there, then try again.',
  state_invalid: 'The sign-in took too long, or was opened twice. Start again.',
  provider_error: 'The sign-in provider did not finish the sign-in. Try again, or sign in with an email code.',
}
const providerError = computed(() => {
  const v = route.query.signin_error
  if (typeof v !== 'string' || v === '') return null
  return t(SIGNIN_ERRORS[v] ?? 'The sign-in did not finish. Try again.')
})

/** The button label for a single sign-on provider. An unknown id shows as itself. */
const ssoName = (id: string): string => (SSO_NAME as Record<string, string>)[id] ?? id
const oidcHref = (name: string) => `${API_BASE}/signin/oidc/${encodeURIComponent(name)}`

async function load() {
  loadError.value = null
  try {
    await refreshState()
  } catch (e) {
    loadError.value = e instanceof ApiError ? e : null
  }
}

async function onSendCode() {
  emailError.value = null
  if (!email.value.trim()) {
    emailError.value = new ApiError(0, 'missing', t('Enter your email address.'), '')
    return
  }
  busy.value = true
  try {
    await api('/signin/email', { body: { email: email.value.trim() }, handle401: true })
    stage.value = 'code'
    await nextTick()
    codeInput.value?.focus()
  } catch (e) {
    if (e instanceof ApiError) emailError.value = e
  } finally {
    busy.value = false
  }
}

async function onResend() {
  resent.value = false
  await onSendCode()
  if (!emailError.value) resent.value = true
}

async function onSignInWithPassword() {
  passwordError.value = null
  if (!email.value.trim()) {
    passwordError.value = new ApiError(0, 'missing', t('Enter your email address.'), '')
    return
  }
  if (!password.value) {
    passwordError.value = new ApiError(0, 'missing', t('Enter your password.'), '')
    return
  }
  busy.value = true
  try {
    await api('/signin/password', { body: { email: email.value.trim(), password: password.value }, handle401: true })
    password.value = ''
    await refreshState()
    const next = typeof route.query.next === 'string' && route.query.next.startsWith('/') ? route.query.next : '/'
    await router.replace(next)
  } catch (e) {
    if (e instanceof ApiError) passwordError.value = e
  } finally {
    busy.value = false
  }
}

async function onSignIn() {
  codeError.value = null
  if (!code.value.trim()) {
    codeError.value = new ApiError(0, 'missing', t('Enter the code.'), '')
    return
  }
  busy.value = true
  try {
    await api('/signin/code', { body: { email: email.value.trim(), code: code.value.trim() }, handle401: true })
    code.value = ''
    await refreshState()
    const next = typeof route.query.next === 'string' && route.query.next.startsWith('/') ? route.query.next : '/'
    await router.replace(next)
  } catch (e) {
    if (e instanceof ApiError) codeError.value = e
  } finally {
    busy.value = false
  }
}

function onUseCode() {
  stage.value = 'email'
  password.value = ''
  passwordError.value = null
}

function onUsePassword() {
  stage.value = 'password'
  emailError.value = null
}

function onOtherEmail() {
  stage.value = 'email'
  code.value = ''
  codeError.value = null
  resent.value = false
}

function onRetry() {
  void load()
}

onMounted(() => { if (!session.state) void load() })
</script>

<template>
  <GwShell plain>
    <section class="signin">
      <h1 class="page-title">{{ t('Sign in') }}</h1>
      <p v-if="stage !== 'password'" class="sub" aria-live="polite">{{ stage === 'email' ? deliveryLine : t('Enter the one-time code to finish signing in.') }}</p>

      <div v-if="loadError" class="notice" role="alert">
        <p>{{ loadError.message }} {{ loadError.fix }}</p>
        <GwButton variant="outline" @click="onRetry">{{ t('Retry') }}</GwButton>
      </div>

      <p v-if="providerError" class="notice" role="alert">{{ providerError }}</p>

      <div v-if="oidc.length > 0 && stage !== 'code'" class="providers">
        <a v-for="name in oidc" :key="name" class="btn outline" :href="oidcHref(name)">{{ t('Continue with {provider}', { provider: ssoName(name) }) }}</a>
        <p class="or">{{ t('or with your email') }}</p>
      </div>

      <hr class="rule-pair">

      <form v-if="stage === 'password'" class="form" novalidate @submit.prevent="onSignInWithPassword">
        <GwField v-slot="{ id, describedBy, invalid }" :label="t('Email')" :error="emailError">
          <input
            :id="id" v-model="email" class="input" type="email" name="username" autocomplete="username" inputmode="email"
            required :aria-describedby="describedBy" :aria-invalid="invalid"
          >
        </GwField>
        <GwField v-slot="{ id, describedBy, invalid }" :label="t('Password')" :error="passwordError">
          <input
            :id="id" v-model="password" class="input" type="password" name="current-password" autocomplete="current-password"
            required :aria-describedby="describedBy" :aria-invalid="invalid"
          >
        </GwField>
        <GwButton variant="primary" type="submit" :busy="busy">{{ t('Sign in') }}</GwButton>
        <div class="links">
          <button type="button" class="btn ghost" @click="onUseCode">{{ t('No password yet, or forgot it? Sign in with an email code') }}</button>
        </div>
      </form>

      <form v-else-if="stage === 'email'" class="form" novalidate @submit.prevent="onSendCode">
        <GwField v-slot="{ id, describedBy, invalid }" :label="t('Email')" :error="emailError">
          <input
            :id="id" v-model="email" class="input" type="email" name="email" autocomplete="email" inputmode="email"
            required :aria-describedby="describedBy" :aria-invalid="invalid"
          >
        </GwField>
        <GwButton variant="primary" type="submit" :busy="busy">{{ t('Send code') }}</GwButton>
        <div class="links">
          <button type="button" class="btn ghost" @click="onUsePassword">{{ t('Sign in with a password instead') }}</button>
        </div>
      </form>

      <form v-else class="form" novalidate @submit.prevent="onSignIn">
        <div class="sent" aria-live="polite">
          <p v-if="delivery">{{ t('We sent a sign-in code to {email}. It works for 10 minutes.', { email }) }}</p>
          <p v-else>
            {{ t('Email is not set up on this gateway, so the code for {email} is printed in the server log.', { email }) }}
            {{ t('Look for the line that starts with "AI Gateway sign-in code". It works for 10 minutes. If you cannot read the server log, ask the person who set up this gateway.') }}
          </p>
          <p v-if="!delivery" class="muted">{{ t('On Cloudflare: Workers & Pages, then your Worker, then Logs.') }} {{ t('On Docker:') }} <span class="mono nowrap">docker compose logs gateway</span>.</p>
          <p v-if="resent" class="muted">{{ t('A new code was sent. Use the newest one.') }}</p>
        </div>
        <GwField v-slot="{ id, describedBy, invalid }" :label="t('Sign-in code')" :error="codeError">
          <input
            :id="id" ref="codeInput" v-model="code" class="input code" type="text" name="one-time-code" autocomplete="one-time-code"
            autocapitalize="characters" spellcheck="false" required :aria-describedby="describedBy" :aria-invalid="invalid"
          >
        </GwField>
        <GwButton variant="primary" type="submit" :busy="busy">{{ t('Sign in') }}</GwButton>
        <div class="links">
          <button type="button" class="btn ghost" @click="onOtherEmail">{{ t('Use another email') }}</button>
          <button type="button" class="btn ghost" :disabled="busy" @click="onResend">{{ t('Send a new code') }}</button>
        </div>
      </form>
    </section>
  </GwShell>
</template>

<style scoped>
.signin { width: min(400px, 100%); margin: 72px auto 0; }
/* h1 weight/size/tracking: the shared h1.page-title rule in styles/app.css (A/DIRECTION.md §2). */
.sub { margin-top: 4px; color: var(--muted); }
.notice { display: grid; gap: 12px; margin-top: 24px; padding: 12px 14px; border-radius: var(--radius-control); background: var(--pill-warning-bg); color: var(--pill-warning-ink); }
.providers { display: grid; gap: 8px; margin-top: 32px; }
.providers .btn { height: var(--field-height); }
.or { margin-top: 16px; color: var(--muted); }
.rule-pair { margin-top: 32px; }
.providers + .rule-pair { margin-top: 12px; }
.form { display: grid; gap: 16px; margin-top: 24px; }
.form > .btn { height: var(--field-height); }
.sent { display: grid; gap: 8px; }
.nowrap { white-space: nowrap; }
.code { font-family: var(--font-mono); letter-spacing: 0.08em; text-transform: uppercase; }
.links .btn.ghost { text-decoration: underline 1px var(--accent); text-underline-offset: 3px; }
.links { display: flex; justify-content: space-between; gap: 8px; margin: -4px -14px 0; }
@media (max-width: 640px) {
  .links .btn { min-height: 44px; white-space: normal; text-align: left; }
  .signin { margin-top: 32px; }
}
</style>
