<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { api, ApiError, type SyncSettings } from '../api'
import GwButton from '../components/GwButton.vue'
import GwShell from '../components/GwShell.vue'
import { t } from '../i18n'
import { currentState, session } from '../session'
import { loadSetupInput, setupProgress, type SetupInput, type SetupStep, type StepId } from '../setup-state'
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
// The saved model setting. "Allow all" is on when every provider with a key allows new models by itself.
const sync = ref<SyncSettings | null>(null)

const progress = computed(() => (input.value ? setupProgress(input.value) : null))
const state = computed(() => session.state)
const isAdmin = computed(() => state.value?.user?.role === 'admin')
const blockedRole = computed(() => state.value && !state.value.needsSetup && state.value.signedIn && !isAdmin.value)

const LOCKED_TEXT: Record<StepId, string> = {
  claim: '',
  key: 'Opens once your account exists.',
  models: 'Opens once a provider key is saved.',
  app: 'Opens once a model is allowed.',
}

const finding = computed(() => {
  const p = progress.value
  if (!p) return t('Four steps, from your account to a first working app.')
  if (p.current === null) return t('Every call your apps make is counted on the dashboard.')
  const next = p.steps.find((s) => s.id === p.current)!
  return t('{done} of 4 steps done. Next: {next}.', { done: p.done, next: next.title })
})

// The side panel only helps before the account exists: who may set up, and where the setup code is.
const showFacts = computed(() => !state.value || state.value.needsSetup)

const allowAll = computed(() => {
  const providers = [...new Set((input.value?.keys ?? []).filter((k) => k.status !== 'retired').map((k) => k.provider))]
  return sync.value !== null && providers.length > 0 && providers.every((p) => sync.value!.autoApprove[p] === true)
})

/**
 * The current step is open. A step finished on this visit stays open too, so its result stays in view,
 * except the models step after "Allow all": nothing is left to choose there, so it folds to its summary.
 * After "Choose models" it stays open, because the person is still turning models on.
 */
function isOpen(id: StepId): boolean {
  if (progress.value?.current === id) return true
  if (lastDone.value !== id) return false
  return id !== 'models' || !allowAll.value
}

function summary(s: SetupStep): string {
  if (s.id === 'models' && allowAll.value) return t('All models allowed, and new ones as they come out.')
  return s.summary
}

/** "01" to "04": the steps are a sequence, so they are numbered. */
function stepIndex(i: number): string {
  return String(i + 1).padStart(2, '0')
}

async function load() {
  loadError.value = null
  try {
    const next = await loadSetupInput(await currentState())
    // Only an admin with a provider key has a model setting to read. Without it, the plain summary shows.
    sync.value = next.keys.length > 0 ? await api<SyncSettings>('/sync').catch(() => null) : null
    input.value = next
  } catch (e) {
    loadError.value = e instanceof ApiError ? e : new ApiError(0, 'unknown', t('The setup state could not be read.'), t('Reload the page.'))
  } finally {
    loading.value = false
  }
}

const router = useRouter()
const stepsEl = ref<HTMLElement | null>(null)

/**
 * Resolves once `el`'s step-body reveal has settled, so focus doesn't land mid-grow. Falls back to
 * a timeout: the reveal is skipped under `prefers-reduced-motion` and while a model switch holds
 * focus (`.no-anim`), and then no `transitionend` for `grid-template-rows` ever fires.
 */
function afterReveal(el: Element): Promise<void> {
  return new Promise((resolve) => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      el.removeEventListener('transitionend', onEnd)
      resolve()
    }
    const onEnd = (e: Event) => {
      if (e.target === el && (e as TransitionEvent).propertyName === 'grid-template-rows') finish()
    }
    el.addEventListener('transitionend', onEnd)
    setTimeout(finish, 240)
  })
}

/** Keyboard users land in the step that just opened, not on the button they pressed. */
async function focusCurrent() {
  await nextTick()
  const current = stepsEl.value?.querySelector('[aria-current="step"] .step-body')
  if (current) await afterReveal(current)
  const target = current?.querySelector<HTMLElement>('input, button, select, textarea')
  target?.focus()
}

async function onStepDone(id: StepId) {
  lastDone.value = id === 'claim' ? null : id
  await load()
  await focusCurrent()
}

function onClaimDone() { void onStepDone('claim') }
function onKeyDone() { void onStepDone('key') }
/**
 * Each model switch reports a change, and the first one finishes the step. Focus moves only when the
 * current step changes, so turning on a second model does not jump the page down to the next step.
 */
async function onModelsChanged() {
  lastDone.value = 'models'
  const before = progress.value?.current
  await load()
  if (progress.value?.current !== before && !anyModelSwitchFocused()) await focusCurrent()
}
/** True while the person is working the model list, so focus is not pulled away from it. */
function anyModelSwitchFocused(): boolean {
  return document.activeElement instanceof HTMLInputElement && document.activeElement.classList.contains('switch')
}
function onModelsChangedEvent() { void onModelsChanged() }
function onAppDone() { lastDone.value = 'app'; void load() }
function onDashboard() { void router.push('/overview') }
function onRetry() { void load() }

onMounted(load)
</script>

<template>
  <GwShell plain>
    <div class="title-row">
      <div>
        <h1 class="page-title">{{ progress?.current === null ? t('Your gateway is ready') : t('Set up this gateway') }}</h1>
        <p class="sub" aria-live="polite">{{ finding }}</p>
        <p v-if="progress && progress.current !== null && !showFacts" class="sub">{{ t('You can leave and come back. Finished steps stay done.') }}</p>
      </div>
    </div>

    <div v-if="blockedRole" class="panel only-admins">
      <p>{{ t('An admin sets this gateway up. Your role is {role}, so there is nothing to do here.', { role: t(state?.user?.role ?? '') }) }}</p>
    </div>

    <div v-else class="setup" :class="{ solo: !showFacts }">
      <section class="panel steps-card" :aria-label="t('Setup steps')">
        <div v-if="loadError" class="load-error" role="alert">
          <p>{{ loadError.message }} <span class="muted">{{ loadError.fix }}</span></p>
          <GwButton variant="outline" @click="onRetry">{{ t('Retry') }}</GwButton>
        </div>
        <ol ref="stepsEl" class="steps">
          <li
            v-for="(s, i) in progress?.steps ?? []" :key="s.id" class="step" :data-status="s.status"
            :aria-current="s.status === 'current' ? 'step' : undefined"
          >
            <div class="step-head">
              <span class="step-idx" aria-hidden="true">{{ stepIndex(i) }}</span>
              <h2>{{ s.title }}</h2>
              <span v-if="s.status === 'done'" class="step-state micro" :class="{ 'no-anim': anyModelSwitchFocused() }">{{ t('Done') }}</span>
            </div>
            <p v-if="s.status === 'done' && !isOpen(s.id)" class="step-summary">{{ summary(s) }}</p>
            <p v-else-if="s.status === 'locked'" class="step-summary">{{ t(LOCKED_TEXT[s.id]) }}</p>
            <div v-if="isOpen(s.id) && input" class="step-body" :class="{ 'no-anim': anyModelSwitchFocused() }">
              <StepClaim v-if="s.id === 'claim'" @done="onClaimDone" />
              <StepKey v-else-if="s.id === 'key'" @done="onKeyDone" />
              <StepModels v-else-if="s.id === 'models'" :keys="input.keys" :models="input.models" @changed="onModelsChangedEvent" />
              <StepApp v-else-if="s.id === 'app' && state?.user" :namespaces="input.namespaces" :tokens="input.tokens" :user="state.user" :done="s.status === 'done'" @done="onAppDone" />
            </div>
          </li>
          <template v-if="loading && !progress">
            <li v-for="i in 4" :key="i" class="step" data-status="locked">
              <div class="step-head"><span class="step-idx" aria-hidden="true">{{ stepIndex(i - 1) }}</span><span class="skeleton title-bar" /></div>
            </li>
          </template>
        </ol>
        <div v-if="progress?.current === null && lastDone !== 'app'" class="finish">
          <GwButton variant="primary" @click="onDashboard">{{ t('Go to your dashboard') }}</GwButton>
          <span class="muted">{{ t('It shows what each app spends, day by day.') }}</span>
        </div>
      </section>

      <aside v-if="showFacts" class="facts">
        <template v-if="state?.setupNeedsCode">
          <h2>{{ t('Where is the setup code?') }}</h2>
          <p>{{ t('The gateway prints it in the server log when it starts, on a line that begins with {line}', { line: 'Setup code:' }) }}</p>
          <p>{{ t('On Cloudflare: Workers & Pages, then your Worker, then Logs.') }} {{ t('On Docker:') }} <span class="mono nowrap">docker compose logs gateway</span>.</p>
          <p class="muted">{{ t('Only a person who can read the server log can set up the gateway. Restarting the gateway prints a new code, and the old one stops working.') }}</p>
        </template>
        <template v-else>
          <h2>{{ t('Who can set this up?') }}</h2>
          <p>{{ t('For one hour after the gateway first starts, the first person here becomes its owner. That is you, if you just deployed it.') }}</p>
          <p class="muted">{{ t('After that hour, the setup code from the server log is needed.') }}</p>
          <p class="muted">{{ t('On Cloudflare: Workers & Pages, then your Worker, then Logs.') }} {{ t('On Docker:') }} <span class="mono nowrap">docker compose logs gateway</span>.</p>
        </template>
      </aside>
    </div>
  </GwShell>
</template>

<style scoped>
/* h1 weight/size/tracking: the shared h1.page-title rule in styles/app.css (A/DIRECTION.md §2). */
.title-row { margin: 16px 0 24px; }
.title-row .sub { margin-top: 4px; color: var(--muted); }
.setup { display: grid; grid-template-columns: minmax(0, 1fr) 300px; gap: var(--gap); align-items: start; }
.setup.solo { grid-template-columns: minmax(0, 728px); }
.steps-card { padding: 8px var(--card-pad); }
.steps { margin: 0; padding: 0; list-style: none; }
.step { padding: 20px 0; }
.step + .step { border-top: 1px solid var(--rule); }
.step-head { display: flex; align-items: center; gap: 12px; }
.step-head h2 { flex: 1; font-size: var(--fs-section); line-height: 24px; font-weight: 500; }
/* Index numbers: current in bold text, done in text, locked faint. The width keeps the titles in one column. */
.step-idx { flex: none; width: 22px; font: 500 12px/24px var(--font-mono); color: var(--faint); }
[data-status="done"] .step-idx { color: var(--text); }
[data-status="current"] .step-idx { color: var(--text); font-weight: 700; }
[data-status="current"] h2 { font-weight: 700; }
[data-status="locked"] h2 { color: var(--muted); }
.step-state {
  flex: none;
  transition: opacity 150ms var(--ease-out), transform 150ms var(--ease-out);
}
/* a model switch flipping done/current back and forth while it holds focus (toggling several
   models fast) must not replay this on every flip; it lands once the person is done toggling. */
.step-state.no-anim { transition: none; }
@starting-style {
  .step-state { opacity: 0; transform: scale(0.9); }
}
.step-summary { margin: 4px 0 0 34px; color: var(--muted); }
[data-status="done"] .step-summary { color: var(--text); }
/* grid-template-rows is the one layout property in this batch (flagged, see DECISIONS): each
   step's content height is unknown and variable, which clip-path can't reserve space for. The
   fields fade in starting partway into the grow, so the two read as one open gesture. */
.step-body {
  margin: 16px 0 4px 34px;
  display: grid;
  grid-template-rows: 1fr;
  overflow: hidden;
  transition: grid-template-rows 200ms var(--ease-out);
}
.step-body.no-anim { transition: none; }
.step-body > * { transition: opacity 140ms var(--ease-out) 60ms; }
.step-body.no-anim > * { transition: none; }
@starting-style {
  .step-body { grid-template-rows: 0fr; }
  .step-body > * { opacity: 0; }
}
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
.finish { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; padding: 16px 0 20px 34px; border-top: 1px solid var(--rule); }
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
