<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ApiError } from '../api'
import GwButton from '../components/GwButton.vue'
import GwShell from '../components/GwShell.vue'
import { count } from '../format'
import { t } from '../i18n'
import { currentState, session } from '../session'
import { loadSetupInput, setupProgress, type SetupInput, type StepId } from '../setup-state'
import StepApp from './setup/StepApp.vue'
import StepClaim from './setup/StepClaim.vue'
import StepKey from './setup/StepKey.vue'
import StepModels from './setup/StepModels.vue'
import './setup/setup.css'

// The first-run setup wizard. The screen's question: "What do I do first?"
// Four steps on one screen. Each step unlocks the next and shows its result. The steps are worked
// out from the gateway's real state (setup-state.ts), so the wizard can be left and resumed.
//
// Layout at 1440: the plain shell's 1040px column holds the steps card (728) and the facts card
// (300, set on the ground with no card) with the 12px gap: 728 + 12 + 300 = 1040. Under 861px the facts card goes under the steps.

const input = ref<SetupInput | null>(null)
const loading = ref(true)
const loadError = ref<ApiError | null>(null)
// The step finished last on this visit stays open, so its result stays in view until the next
// step is done. The claim step is the exception: its result is the signed-in name in its summary.
const lastDone = ref<StepId | null>(null)

const progress = computed(() => (input.value ? setupProgress(input.value) : null))
const state = computed(() => session.state)
const isAdmin = computed(() => state.value?.user?.role === 'admin')
const blockedRole = computed(() => state.value && !state.value.needsSetup && state.value.signedIn && !isAdmin.value)
const host = typeof location === 'undefined' ? '' : location.host

const LOCKED_TEXT: Record<StepId, string> = {
  claim: '',
  key: 'Opens once your account exists.',
  models: 'Opens once a provider key is saved.',
  app: 'Opens once a model is allowed.',
}

const finding = computed(() => {
  const p = progress.value
  if (!p) return t('Four steps, from your account to a first working app.')
  if (p.current === null) return t('Your gateway is ready. Every call your apps make is counted on the dashboard.')
  const next = p.steps.find((s) => s.id === p.current)!
  return t('{done} of 4 steps done. Next: {next}.', { done: p.done, next: next.title })
})

const activeModels = computed(() => input.value?.models.filter((m) => m.status === 'active').length ?? 0)
const keyCount = computed(() => input.value?.keys.filter((k) => k.status !== 'retired').length ?? 0)
const listedModels = computed(() => input.value?.models.filter((m) => m.status !== 'retired').length ?? 0)

function isOpen(id: StepId): boolean {
  return progress.value?.current === id || lastDone.value === id
}

async function load() {
  loadError.value = null
  try {
    input.value = await loadSetupInput(await currentState())
  } catch (e) {
    loadError.value = e instanceof ApiError ? e : new ApiError(0, 'unknown', t('The setup state could not be read.'), t('Reload the page.'))
  } finally {
    loading.value = false
  }
}

const router = useRouter()
const stepsEl = ref<HTMLElement | null>(null)

/** Keyboard users land in the step that just opened, not on the button they pressed. */
async function focusCurrent() {
  await nextTick()
  const current = stepsEl.value?.querySelector('[aria-current="step"] .step-body')
  const target = current?.querySelector<HTMLElement>('input, button, [role="radio"], select, textarea')
  target?.focus()
}

async function onStepDone(id: StepId) {
  lastDone.value = id === 'claim' ? null : id
  await load()
  await focusCurrent()
}

function onClaimDone() { void onStepDone('claim') }
function onKeyDone() { void onStepDone('key') }
function onModelsChanged() { lastDone.value = 'models'; void load().then(focusCurrent) }
function onAppDone() { lastDone.value = 'app'; void load() }
function onDashboard() { void router.push('/overview') }
function onRetry() { void load() }

onMounted(load)
</script>

<template>
  <GwShell plain>
    <div class="title-row">
      <div>
        <h1>{{ t('Set up this gateway') }}</h1>
        <p class="sub" aria-live="polite">{{ finding }}</p>
      </div>
    </div>

    <div v-if="blockedRole" class="panel only-admins">
      <p>{{ t('An admin sets this gateway up. Your role is {role}, so there is nothing to do here.', { role: t(state?.user?.role ?? '') }) }}</p>
    </div>

    <div v-else class="setup">
      <section class="panel steps-card" :aria-label="t('Setup steps')">
        <div v-if="loadError" class="load-error" role="alert">
          <p>{{ loadError.message }} <span class="muted">{{ loadError.fix }}</span></p>
          <GwButton variant="outline" @click="onRetry">{{ t('Retry') }}</GwButton>
        </div>
        <ol ref="stepsEl" class="steps">
          <li
            v-for="s in progress?.steps ?? []" :key="s.id" class="step" :data-status="s.status"
            :aria-current="s.status === 'current' ? 'step' : undefined"
          >
            <div class="step-head">
              <span class="step-mark" aria-hidden="true" />
              <h2>{{ s.title }}</h2>
              <span class="step-state">{{ s.status === 'done' ? t('Done') : '' }}</span>
            </div>
            <p v-if="s.status === 'done' && !isOpen(s.id)" class="step-summary">{{ s.summary }}</p>
            <p v-else-if="s.status === 'locked'" class="step-summary">{{ t(LOCKED_TEXT[s.id]) }}</p>
            <div v-if="isOpen(s.id) && input" class="step-body">
              <StepClaim v-if="s.id === 'claim'" @done="onClaimDone" />
              <StepKey v-else-if="s.id === 'key'" @done="onKeyDone" />
              <StepModels v-else-if="s.id === 'models'" :keys="input.keys" :models="input.models" @changed="onModelsChanged" />
              <StepApp v-else-if="s.id === 'app' && state?.user" :namespaces="input.namespaces" :tokens="input.tokens" :user="state.user" :done="s.status === 'done'" @done="onAppDone" />
            </div>
          </li>
          <template v-if="loading && !progress">
            <li v-for="i in 4" :key="i" class="step" data-status="locked">
              <div class="step-head"><span class="step-mark" aria-hidden="true" /><span class="skeleton title-bar" /></div>
            </li>
          </template>
        </ol>
        <div v-if="progress?.current === null && lastDone !== 'app'" class="finish">
          <GwButton variant="primary" @click="onDashboard">{{ t('Go to your dashboard') }}</GwButton>
          <span class="muted">{{ t('It shows what each app spends, day by day.') }}</span>
        </div>
      </section>

      <aside class="facts">
        <template v-if="!state || state.needsSetup">
          <template v-if="state?.setupNeedsCode">
            <h2>{{ t('Where is the setup code?') }}</h2>
            <p>{{ t('The gateway prints it in the server log when it starts, on a line that begins with {line}', { line: 'Setup code:' }) }}</p>
            <p>{{ t('Deployed with the Cloudflare button? Open your Worker in the Cloudflare dashboard, then Logs, and search for {line}', { line: 'Setup code' }) }}</p>
            <p>{{ t('With Docker, this prints it:') }}</p>
            <p class="mono cmd">docker compose logs gateway | grep "Setup code"</p>
            <p class="muted">{{ t('Only a person who can read the server log can claim the gateway. Restarting the gateway prints a new code, and the old one stops working.') }}</p>
          </template>
          <template v-else>
            <h2>{{ t('Who can set this up?') }}</h2>
            <p>{{ t('For one hour after the gateway first starts, the first person here becomes its owner. That is you, if you just deployed it.') }}</p>
            <p class="muted">{{ t('After that hour, the setup code from the server log is needed.') }}</p>
          </template>
        </template>
        <template v-else>
          <h2>{{ t('This gateway') }}</h2>
          <dl class="kv">
            <div><dt>{{ t('Address') }}</dt><dd>{{ host }}</dd></div>
            <div><dt>{{ t('Provider keys') }}</dt><dd class="num">{{ count(keyCount) }}</dd></div>
            <div><dt>{{ t('Models allowed') }}</dt><dd class="num">{{ count(activeModels) }} <span class="muted">{{ t('of {total}', { total: count(listedModels) }) }}</span></dd></div>
            <div><dt>{{ t('Apps') }}</dt><dd class="num">{{ count(input?.namespaces.length ?? 0) }}</dd></div>
            <div><dt>{{ t('Test message') }}</dt><dd>{{ input?.answeredCalls.length ? t('Answered') : t('Not yet') }}</dd></div>
          </dl>
          <p class="muted">{{ t('Each step reads the gateway itself. Leave at any time and pick up where you stopped.') }}</p>
        </template>
      </aside>
    </div>
  </GwShell>
</template>

<style scoped>
.title-row { margin: 16px 0 24px; }
.title-row h1 { font-size: var(--fs-title); line-height: 32px; font-weight: 600; letter-spacing: -0.01em; }
.title-row .sub { margin-top: 4px; color: var(--muted); }
.setup { display: grid; grid-template-columns: minmax(0, 1fr) 300px; gap: var(--gap); align-items: start; }
.steps-card { padding: 8px var(--card-pad); }
.steps { margin: 0; padding: 0; list-style: none; }
.step { padding: 20px 0; }
.step + .step { border-top: 1px solid var(--rule); }
.step-head { display: flex; align-items: center; gap: 12px; }
.step-head h2 { flex: 1; font-size: var(--fs-section); line-height: 24px; font-weight: 500; }
.step-mark { width: 10px; height: 10px; flex: none; border-radius: 50%; border: 1.5px solid var(--control); }
[data-status="done"] .step-mark { background: var(--text); border-color: var(--text); }
[data-status="current"] .step-mark { border-color: var(--text); }
[data-status="locked"] h2 { color: var(--muted); }
.step-state { color: var(--muted); font-size: var(--fs-small); }
[data-status="current"] .step-state { color: var(--text); font-weight: 500; }
.step-summary { margin: 4px 0 0 22px; color: var(--muted); }
[data-status="done"] .step-summary { color: var(--text); }
.step-body { margin: 16px 0 4px 22px; }
.title-bar { display: inline-block; width: 200px; height: 14px; }
.load-error { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 16px 0; }
.facts { display: grid; gap: 12px; padding: 22px 4px 0; }
.facts .nowrap { white-space: nowrap; }
.facts .cmd { padding: 8px 10px; border-radius: var(--radius-control); background: var(--raised); user-select: all; }
.facts h2 { font-size: var(--fs-section); line-height: 24px; font-weight: 500; }
.kv { display: grid; margin: 0; }
.kv div { display: flex; justify-content: space-between; gap: 12px; padding: 6px 0; }
.kv div + div { border-top: 1px solid var(--rule); }
.kv dt { color: var(--muted); }
.kv dd { margin: 0; text-align: right; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.only-admins { max-width: 640px; }
.finish { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; padding: 16px 0 20px 22px; border-top: 1px solid var(--rule); }
.finish .btn { height: var(--field-height); }
@media (max-width: 860px) {
  .setup { grid-template-columns: minmax(0, 1fr); }
  .facts { padding: 12px 0 0; }
}
@media (max-width: 640px) {
  .steps-card { padding: 4px 16px; }
  .step-body { margin-left: 0; }
}
</style>
