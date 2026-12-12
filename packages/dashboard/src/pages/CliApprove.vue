<script setup lang="ts">
import { t } from '../i18n'
import { computed, nextTick, onBeforeUnmount, ref } from 'vue'
import { api, ApiError } from '../api'
import GwButton from '../components/GwButton.vue'
import GwShell from '../components/GwShell.vue'
import { shownError } from '../reports'
import { session } from '../session'
import { ageText, cliCodeProblem, normalizeCliCode, showCliCode } from './cli-code'

// Approve a sign-in from the terminal, at /admin/cli. The screen's question: "Is this my terminal asking to sign in?"
// The link `gw login` prints carries no code: the person types the code their terminal shows, so a
// link sent by someone else cannot be approved with one click. A `?code=` in the address is ignored.
// After a valid code: when the request was made, one sentence on what approving does, Approve, and Cancel.
// Each wrong code counts toward the gateway's limit of tries; the gateway's message says so.
// A person who is not signed in is sent to sign-in first and comes back here.

/** What GET /cli/login/:userCode answers. The age fields are read when the gateway sends one. */
interface CliLogin { userCode: string; createdAt: number; state: 'pending' | 'approved'; ageMs?: number; ageSeconds?: number; now?: number }

/** How often "started 40 seconds ago" is brought up to date. */
const AGE_TICK_MS = 5000

const typed = ref('')
const fieldError = ref<string | null>(null)
const checkError = ref<ApiError | null>(null)
const checking = ref(false)
const request = ref<CliLogin | null>(null)
const approving = ref(false)
const approveError = ref<ApiError | null>(null)
const approvedNow = ref(false)
const input = ref<HTMLInputElement | null>(null)

/** Age of the request when it was read, and the local time of that read, so the age can tick on. */
const ageAtRead = ref(0)
const readAt = ref(0)
const tick = ref(Date.now())
let timer: ReturnType<typeof setInterval> | undefined
onBeforeUnmount(() => clearInterval(timer))

const who = computed(() => session.state?.user?.name ?? t('you'))
const code = computed(() => normalizeCliCode(typed.value))
const age = computed(() => t(ageText(ageAtRead.value + Math.max(0, tick.value - readAt.value))))
// One sentence with the command name in the middle, split at the {command} mark so the name can be styled.
const approveText = computed(() => {
  const [before = '', after = ''] = t('Approve only if you started {command} in your own terminal just now. Approving gives that terminal access as {who} for 12 hours.', { who: who.value }).split('{command}')
  return [before, after]
})

function ageOf(r: CliLogin, nowLocal: number): number {
  if (typeof r.ageMs === 'number') return r.ageMs
  if (typeof r.ageSeconds === 'number') return r.ageSeconds * 1000
  return (typeof r.now === 'number' ? r.now : nowLocal) - r.createdAt
}

function onInput(e: Event) {
  typed.value = (e.target as HTMLInputElement).value
  fieldError.value = null
  checkError.value = null
}

async function onCheck() {
  const problem = cliCodeProblem(typed.value)
  if (problem) {
    fieldError.value = t(problem)
    return
  }
  checking.value = true
  checkError.value = null
  try {
    const r = await api<CliLogin>(`/cli/login/${encodeURIComponent(code.value)}`)
    const nowLocal = Date.now()
    request.value = r
    ageAtRead.value = Math.max(0, ageOf(r, nowLocal))
    readAt.value = nowLocal
    tick.value = nowLocal
    clearInterval(timer)
    timer = setInterval(() => { tick.value = Date.now() }, AGE_TICK_MS)
  } catch (e) {
    checkError.value = shownError(e)
  } finally {
    checking.value = false
  }
}

async function onApprove() {
  approving.value = true
  approveError.value = null
  try {
    await api(`/cli/login/${encodeURIComponent(code.value)}/approve`, { method: 'POST', body: {} })
    approvedNow.value = true
    clearInterval(timer)
    if (request.value) request.value = { ...request.value, state: 'approved' }
  } catch (e) {
    approveError.value = shownError(e)
  } finally {
    approving.value = false
  }
}

async function onCancel() {
  clearInterval(timer)
  request.value = null
  approveError.value = null
  typed.value = ''
  await nextTick()
  input.value?.focus()
}
</script>

<template>
  <GwShell plain>
    <section class="cli">
      <h1 class="page-title">{{ t('Approve a sign-in from your terminal') }}</h1>

      <form v-if="!request" class="card" novalidate @submit.prevent="onCheck">
        <label for="cli-code" class="label">{{ t('Type the code your terminal shows') }}</label>
        <input
          id="cli-code"
          ref="input"
          class="input code-input"
          :value="typed"
          name="code"
          inputmode="text"
          autocomplete="off"
          autocapitalize="characters"
          spellcheck="false"
          maxlength="16"
          :aria-invalid="fieldError || checkError ? true : undefined"
          aria-describedby="cli-code-note"
          @input="onInput"
        />
        <p id="cli-code-note" :class="fieldError || checkError ? 'error' : 'muted'" aria-live="polite">
          <template v-if="fieldError">{{ fieldError }}</template>
          <template v-else-if="checkError">{{ checkError.message }} {{ checkError.fix }}</template>
          <template v-else>{{ t('8 letters and digits. Spaces, dashes and small letters are fine.') }}</template>
        </p>
        <GwButton variant="primary" type="submit" :busy="checking">{{ t('Check code') }}</GwButton>
      </form>

      <div v-else class="card">
        <p class="label">{{ t('Code') }}</p>
        <p class="code">{{ showCliCode(request.userCode) }}</p>

        <div v-if="request.state === 'pending'" class="ask">
          <p class="muted">{{ t('Started {age}.', { age }) }}</p>
          <p>{{ approveText[0] }}<code>gw login</code>{{ approveText[1] }}</p>
          <p v-if="approveError" class="error" role="alert">{{ approveError.message }} {{ approveError.fix }}</p>
          <div class="actions">
            <GwButton variant="primary" :busy="approving" @click="onApprove">{{ t('Approve sign-in') }}</GwButton>
            <button type="button" class="card-link cancel" @click="onCancel">{{ t('Cancel') }}</button>
          </div>
        </div>

        <div v-else class="done" role="status" aria-live="polite">
          <p class="result"><span class="dot" aria-hidden="true" />{{ approvedNow ? t('Approved.') : t('This sign-in is already approved.') }} {{ t('Your terminal is signed in as {who}.', { who }) }}</p>
          <p class="muted">{{ t('You can close this tab.') }}</p>
        </div>
      </div>
    </section>
  </GwShell>
</template>

<style scoped>
.cli { width: min(480px, 100%); margin: 72px auto 0; }
/* h1 weight/size/tracking: the shared h1.page-title rule in styles/app.css (A/DIRECTION.md §2). */
.card { display: grid; gap: 12px; margin-top: 24px; padding: var(--card-pad); background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-card); }
.label { font-weight: 500; }
/* a code typed and compared by eye: mono, large, spaced (the sheet allows mono for IDs and codes) */
.code-input { height: 56px; font-family: var(--font-mono); font-size: 28px; letter-spacing: 0.08em; text-transform: uppercase; }
.code { font-family: var(--font-mono); font-size: 36px; line-height: 44px; letter-spacing: 0.08em; font-variant-numeric: tabular-nums; margin-top: -8px; }
.card > .btn { justify-self: start; margin-top: 4px; }
.ask, .done { display: grid; gap: 12px; }
.actions { display: flex; align-items: center; gap: 20px; margin-top: 4px; }
.cancel::after { content: none; }
.result { display: flex; align-items: center; gap: 8px; font-weight: 500; }
/* "Approved": a one-time confirmation, not a live indicator — plain ink, not green (A/DIRECTION.md
   §13, no --positive token; same convention as GwAttemptTrail's .ok .dot). */
.dot { width: 8px; height: 8px; flex: none; border-radius: 50%; background: var(--text); }
.error { color: var(--negative); }
code { font-family: var(--font-mono); font-size: 13px; }
@media (max-width: 640px) {
  .cli { margin-top: 32px; }
  .code { font-size: 30px; }
}
</style>
