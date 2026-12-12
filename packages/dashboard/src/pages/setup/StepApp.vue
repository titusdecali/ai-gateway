<script setup lang="ts">
import { t } from '../../i18n'
import { computed, onBeforeUnmount, ref } from 'vue'
import { useRouter } from 'vue-router'
import { api, ApiError, runCall, type GatewayToken, type Namespace, type NewGatewayToken, type RunAnswer, type User, TIERS } from '../../api'
import GwButton from '../../components/GwButton.vue'
import GwCopy from '../../components/GwCopy.vue'
import GwField from '../../components/GwField.vue'
import GwKeyReveal from '../../components/GwKeyReveal.vue'
import { money } from '../../format'
import { snippets, type SnippetLang } from './snippets'
import './setup.css'

// Step 4 of setup, and the Add app panel on Access > Apps. One name makes three things at once: an
// app (a namespace) for its calls, an automated-app access key that only this app uses, and in setup
// a monthly spending limit for it. The same press sends a test message, so the owner sees it work.
// The code for a developer is folded away.
// The key value lives in this component only; it is gone when the page or panel is left.
const props = withDefaults(defineProps<{
  namespaces: Namespace[]
  tokens: GatewayToken[]
  user: User
  done?: boolean
  /** 'setup' is the wizard's step (resume, spending limit, dashboard button). 'add' is the Add app panel. */
  mode?: 'setup' | 'add'
}>(), { done: false, mode: 'setup' })
const emit = defineEmits<{ done: []; created: [name: string] }>()
const router = useRouter()
const inSetup = props.mode === 'setup'

// The cheapest model that works is enough to prove the setup. The developer picks later.
const TEST_TIER = 'cheapest'
/** The default name is there to replace, so focusing the field selects it. */
function onNameFocus(e: FocusEvent) { (e.target as HTMLInputElement).select() }
// Namespace names allow lowercase letters, digits and dashes. Longer names are cut here.
const MAX_SLUG = 60
// The same rule the gateway checks: 1 to 5 parts of lowercase letters, digits and dashes, joined by dots.
const NAME = /^[a-z0-9-]+(\.[a-z0-9-]+){0,4}$/
// A small first limit: enough for testing and light use, low enough that a runaway loop costs little.
const DEFAULT_MONTHLY_LIMIT = '20'

const appName = ref(inSetup ? t('My first app') : '')
const shortName = ref('')
const shortEdited = ref(false)
const shortError = ref<string | null>(null)
const limit = ref(inSetup ? DEFAULT_MONTHLY_LIMIT : '')
const limitError = ref<string | null>(null)
const limitSet = ref<number | null>(null)
const limitApiError = ref<ApiError | null>(null)
const creating = ref(false)
const createError = ref<ApiError | null>(null)
const token = ref<NewGatewayToken | null>(null)
// A visit that resumes setup continues the app made earlier instead of making a second one.
const resumed = inSetup ? props.namespaces[0]?.name ?? null : null
const namespace = ref<string | null>(resumed)
// The name the owner typed lives on the first key made for the app. Without one, the short name is shown.
const resumedName = resumed ? props.tokens.find((k) => k.allowed_namespaces.includes(resumed))?.label ?? readable(resumed) : null
const calling = ref(false)
const callError = ref<ApiError | null>(null)
const answer = ref<RunAnswer | null>(null)
const cost = ref<number | null>(null)
const lang = ref<SnippetLang>('openai')

const origin = typeof location === 'undefined' ? '' : location.origin
// The example asks for Fast and smart, the model choice the key screen tells the owner to type.
const EXAMPLE_TIER = 'fast-smart'
const code = computed(() => token.value && namespace.value ? snippets(lang.value, { origin, token: token.value.token, namespace: namespace.value, tier: EXAMPLE_TIER }) : '')
// OpenAI-style calls first: the key allows one app, so they need no gateway headers. The gateway's own format is last.
const LANGS = computed<{ id: SnippetLang; label: string }[]>(() => [
  { id: 'openai', label: 'curl' }, { id: 'ts', label: 'TypeScript' }, { id: 'py', label: 'Python' }, { id: 'curl', label: t('Gateway format') },
])
const TIER_LIST = TIERS.join(', ')
const autoShort = computed(() => freeName(slug(appName.value)))
const short = computed(() => (shortEdited.value ? shortName.value.trim() : autoShort.value))
const nameHint = computed(() => (inSetup ? t('Its short name is {name}. You can add more apps later.', { name: short.value }) : t('Its short name is {name}.', { name: short.value })))

/** "my-first-app" becomes "My first app", for an app whose typed name was not kept. */
function readable(short: string): string {
  const words = short.replace(/[-.]+/g, ' ').trim()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** "Website chat!" becomes "website-chat". Empty becomes "app". */
function slug(name: string): string {
  const s = name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, MAX_SLUG).replace(/-+$/, '')
  return s || 'app'
}

/** The slug, with -2, -3... added when that namespace exists already. */
function freeName(base: string): string {
  const taken = new Set(props.namespaces.map((n) => n.name))
  if (!taken.has(base)) return base
  for (let i = 2; ; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`
}

/**
 * The caller name for the app's automated-app key: the short name, with -2, -3... added when another
 * access key already calls under it. Two keys with one caller name would share one row in "Who called"
 * and one spending limit. A key made earlier for this same app only (a resumed setup) may share it.
 */
function freeCaller(base: string, app: string): string {
  const taken = new Set(props.tokens
    .filter((k) => !(k.actor_type === 'agent' && k.allowed_namespaces.length === 1 && k.allowed_namespaces[0] === app))
    .map((k) => k.actor_id))
  if (!taken.has(base)) return base
  for (let i = 2; ; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`
}

function requestId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const b = crypto.getRandomValues(new Uint8Array(16))
  b[6] = (b[6]! & 0x0f) | 0x40
  b[8] = (b[8]! & 0x3f) | 0x80
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

function onShortInput(e: Event) {
  shortEdited.value = true
  shortName.value = (e.target as HTMLInputElement).value
}

/** The typed monthly limit in US dollars, null for none, or an error shown under the field. */
function readLimit(): { value: number | null; error?: string } {
  const s = limit.value.trim().replace(/^\$/, '')
  if (s === '') return { value: null }
  if (!/^\d+(\.\d+)?$/.test(s) || Number(s) <= 0) return { value: null, error: t('Use an amount in US dollars above 0, such as 20. Leave it empty for no limit.') }
  return { value: Number(s) }
}

async function onCreate() {
  createError.value = null
  shortError.value = null
  limitError.value = null
  const name = resumedName ?? appName.value.trim()
  if (!name) {
    createError.value = new ApiError(0, 'missing', t('Give the app a name.'), '')
    return
  }
  const ns = namespace.value ?? short.value
  if (!namespace.value) {
    if (!NAME.test(ns)) { shortError.value = t('Use lowercase letters, digits and dashes, with up to 5 parts joined by dots, such as billing.invoices.'); return }
    if (props.namespaces.some((n) => n.name === ns)) { shortError.value = t('An app with this short name exists. Choose another.'); return }
  }
  const cap = inSetup && !resumed ? readLimit() : { value: null }
  if (cap.error) { limitError.value = cap.error; return }
  creating.value = true
  try {
    // A retry after the key failed reuses the app made on the first try, so no empty app is left behind.
    if (!namespace.value) {
      await api<Namespace>('/namespaces', { body: { name: ns } })
      namespace.value = ns
    }
    // An automated-app key owned by the person: calls show under the app, not under the person, and
    // it never expires, because an app that silently stops a month later is worse than one to revoke.
    token.value = await api<NewGatewayToken>('/tokens', {
      body: { label: name, actorType: 'agent', actorId: freeCaller(ns, ns), ownerId: props.user.id, allowedNamespaces: [ns] },
    })
    emit('created', ns)
  } catch (e) {
    if (e instanceof ApiError) createError.value = e
  } finally {
    creating.value = false
  }
  if (!token.value) return
  if (cap.value !== null) await makeLimit(name, ns, cap.value)
  await onTest()
}

/** A spending limit for the new app on the Alerts and limits page: calls stop at the amount each month. */
async function makeLimit(name: string, ns: string, usd: number) {
  limitApiError.value = null
  try {
    await api('/alert-rules', {
      body: {
        name: t('{app} monthly spending limit', { app: name }).slice(0, 100), kind: 'cap', scopeType: 'namespace', scopeValue: ns,
        metric: 'spend', window: 'month', threshold: usd, recipients: [props.user.email], notifyOwner: false,
      },
    })
    limitSet.value = usd
  } catch (e) {
    if (e instanceof ApiError) limitApiError.value = e
  }
}

async function onTest() {
  if (!token.value || !namespace.value) return
  const id = requestId()
  calling.value = true
  callError.value = null
  answer.value = null
  cost.value = null
  try {
    answer.value = await runCall(token.value.token, {
      envelope_version: '1', namespace: namespace.value, tier: TEST_TIER, request_id: id,
      input: { messages: [{ role: 'user', content: 'Say hello in five words.' }] },
    })
    cost.value = answer.value.usage.cost_usd
    emit('done')
  } catch (e) {
    if (e instanceof ApiError) callError.value = e
  } finally {
    calling.value = false
  }
}

// A cost far below a cent reads like a typo as a number.
const CENT = 0.01
const costLine = computed(() => {
  if (cost.value === null) return t('You can see this test on the dashboard.')
  if (cost.value === 0) return t('This test was free. You can see it on the dashboard.')
  if (cost.value < CENT) return t('This test cost less than a cent. You can see the exact cost on the dashboard.')
  return t('This test cost {cost}. You can see it on the dashboard.', { cost: money(cost.value) })
})
const callsLink = computed(() => ({ path: '/logs', query: { namespace: namespace.value ?? '' } }))
// Add app sets no limit (setup does). The owner is told at once, with the form already aimed at this app.
const newCapLink = computed(() => ({ path: '/alerts', query: { rule: 'new', kind: 'cap', namespace: namespace.value ?? '' } }))

function onLang(id: SnippetLang) {
  lang.value = id
}

function onDashboard() {
  void router.push('/overview')
}

onBeforeUnmount(() => { token.value = null })
</script>

<template>
  <div class="step-form wide app-step">
    <template v-if="!token">
      <p v-if="resumed" class="lead">{{ t('You started the app {app} earlier. Its access key was shown only once, so this makes a new one.', { app: resumedName ?? '' }) }}</p>
      <p v-else-if="inSetup" class="lead">{{ t('An app is anything that will use AI through this gateway, such as a chat on your website or a script. The gateway counts the calls and cost of each app apart.') }}</p>
      <form class="step-form" novalidate @submit.prevent="onCreate">
        <template v-if="!resumed">
          <GwField v-slot="{ id, describedBy, invalid }" :label="t('App name')" :hint="nameHint" :error="createError">
            <input :id="id" v-model="appName" class="input" type="text" autocomplete="off" maxlength="100" required :aria-describedby="describedBy" :aria-invalid="invalid" @focus="onNameFocus">
          </GwField>
          <details class="dev" :open="shortError !== null">
            <summary>{{ t('For engineers: change the short name') }}</summary>
            <GwField v-slot="{ id, describedBy, invalid }" :label="t('Short name')" :hint="t('Used in code to say which app is calling. Lowercase letters, digits and dashes.')" :error="shortError">
              <input :id="id" :value="short" class="input mono-input" autocomplete="off" spellcheck="false" maxlength="200" :aria-describedby="describedBy" :aria-invalid="invalid" @input="onShortInput">
            </GwField>
          </details>
          <GwField v-if="inSetup" v-slot="{ id, describedBy, invalid }" :label="t('Monthly spending limit for this app')" :hint="t('Calls from this app stop when it spends this much in a month. You see it on the Alerts and limits page.')" :error="limitError">
            <span class="money-input">
              <span class="muted" aria-hidden="true">$</span>
              <input :id="id" v-model="limit" class="input num-input" inputmode="decimal" autocomplete="off" :aria-describedby="describedBy" :aria-invalid="invalid">
            </span>
          </GwField>
        </template>
        <div class="actions">
          <GwButton variant="primary" type="submit" :busy="creating">{{ resumed ? t('Make a new access key') : t('Create app and send a test message') }}</GwButton>
          <p v-if="resumed && createError" class="form-error" role="alert">{{ createError.message }} <span>{{ createError.fix }}</span></p>
        </div>
      </form>
    </template>

    <template v-else>
      <GwKeyReveal :token="token.token" :title="t('Access key for {app}', { app: token.label })" :expires-at="token.expires_at" :one-app="true" :allowed-tiers="token.allowed_tiers" />
      <p v-if="!inSetup" class="muted no-cap">{{ t('No spending limit on this app.') }} <RouterLink class="card-link" :to="newCapLink">{{ t('Set one') }}</RouterLink></p>
      <p v-if="limitSet !== null" class="muted">{{ t('Spending limit set to {amount} a month. You see it on the Alerts and limits page.', { amount: money(limitSet) }) }}</p>
      <p v-if="limitApiError" class="form-error" role="alert">{{ t('The spending limit was not saved.') }} {{ limitApiError.message }} <span>{{ limitApiError.fix }}</span></p>

      <div class="test" aria-live="polite">
        <p v-if="calling" class="muted" role="status">{{ t('Sending a test message.') }}</p>
        <p v-if="callError" class="form-error" role="alert">{{ callError.message }} <span>{{ callError.fix }}</span></p>
        <div v-if="answer" class="answer">
          <p class="ok"><span class="dot ok" aria-hidden="true" /> {{ t('It works. The AI answered:') }}</p>
          <blockquote class="answer-text">{{ answer.output.text }}</blockquote>
          <p class="muted">{{ costLine }}</p>
        </div>
        <div v-if="!calling && (callError || (answer && !inSetup))" class="actions">
          <GwButton v-if="callError" variant="primary" @click="onTest">{{ t('Try the test again') }}</GwButton>
          <RouterLink v-if="!inSetup" class="card-link" :to="callsLink">{{ t("See this app's calls") }}</RouterLink>
        </div>
      </div>

      <details class="dev">
        <summary>{{ t('Example code for your developer') }}</summary>
        <div class="code-block">
          <div class="code-head">
            <div class="segmented" role="group" :aria-label="t('Code language')">
              <button v-for="l in LANGS" :key="l.id" type="button" :aria-pressed="lang === l.id" @click="onLang(l.id)">{{ l.label }}</button>
            </div>
            <GwCopy :text="code" :label="t('Copy code')" />
          </div>
          <pre><code>{{ code }}</code></pre>
          <p v-if="lang === 'curl'" class="muted note">{{ t('The {tier} value is the model choice. It can be {list}. The Models page shows the model each one uses.', { tier: 'tier', list: TIER_LIST }) }}</p>
          <p v-else class="muted note">{{ t('For the model, use {list}. The Models page shows the model each one uses.', { list: TIER_LIST }) }}</p>
          <p v-if="lang === 'ts' || lang === 'py'" class="muted note">{{ t('Set GW_TOKEN to the access key above. Any OpenAI-compatible client works.') }}</p>
        </div>
      </details>
    </template>

    <div v-if="inSetup && done" class="actions">
      <GwButton variant="primary" @click="onDashboard">{{ t('Go to your dashboard') }}</GwButton>
      <span class="muted">{{ t('It shows what each app spends, day by day.') }}</span>
    </div>
  </div>
</template>

<style scoped>
.app-step { gap: 20px; }
.lead { max-width: 560px; }
.code-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.money-input { display: flex; align-items: center; gap: 8px; }
.money-input .input { max-width: 140px; }
.mono-input { font-family: var(--font-mono); }
.test { display: grid; gap: 12px; }
.answer { display: grid; gap: 8px; }
.ok { display: flex; align-items: center; gap: 8px; font-weight: 600; }
.dot.ok { width: 8px; height: 8px; border-radius: 50%; background: var(--positive); }
.answer-text { margin: 0; padding: 8px 0 8px 14px; border-left: 2px solid var(--border); font-size: var(--fs-section); line-height: 24px; }
.dev summary { cursor: pointer; color: var(--muted); }
.dev[open] summary { margin-bottom: 12px; }
.code-block { display: grid; gap: 8px; }
pre { margin: 0; padding: 16px; overflow: auto; border: 1px solid var(--border); border-radius: var(--radius-card); background: var(--surface); }
pre code { font-family: var(--font-mono); font-size: 13px; line-height: 20px; white-space: pre; }
.note { font-size: var(--fs-small); }
.no-cap { font-size: var(--fs-small); }
.no-cap .card-link { font-size: var(--fs-small); }
</style>
