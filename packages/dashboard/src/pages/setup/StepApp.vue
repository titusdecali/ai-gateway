<script setup lang="ts">
import { t } from '../../i18n'
import { computed, onBeforeUnmount, ref } from 'vue'
import { useRouter } from 'vue-router'
import { api, ApiError, runCall, type GatewayToken, type Namespace, type NewGatewayToken, type RunAnswer, type User, TIERS } from '../../api'
import GwButton from '../../components/GwButton.vue'
import GwCopy from '../../components/GwCopy.vue'
import GwField from '../../components/GwField.vue'
import { money } from '../../format'
import { snippets, type SnippetLang } from './snippets'

// Step 4: connect the first app. One name makes two things at once: a group for the app's calls
// (a namespace) and a key the app uses to call (a gateway token). Then one button sends a test
// message, so the owner sees it work. The code for a developer is folded away.
// The key value lives in this component only; it is gone when the page is left.
const props = defineProps<{ namespaces: Namespace[]; tokens: GatewayToken[]; user: User; done: boolean }>()
const emit = defineEmits<{ done: [] }>()
const router = useRouter()

// The cheapest model that works is enough to prove the setup. The developer picks later.
const TEST_TIER = 'cheapest'
/** The default name is there to replace, so focusing the field selects it. */
function onNameFocus(e: FocusEvent) { (e.target as HTMLInputElement).select() }
// Namespace names allow lowercase letters, digits and dashes. Longer names are cut here.
const MAX_SLUG = 60

const appName = ref(t('My first app'))
const creating = ref(false)
const createError = ref<ApiError | null>(null)
const token = ref<NewGatewayToken | null>(null)
// A visit that resumes setup continues the app made earlier instead of making a second one.
const resumed = props.namespaces[0]?.name ?? null
const namespace = ref<string | null>(resumed)
// The name the owner typed lives on the first key made for the app. Without one, the short name is shown.
const resumedName = resumed ? props.tokens.find((k) => k.allowed_namespaces.includes(resumed))?.label ?? readable(resumed) : null
const calling = ref(false)
const callError = ref<ApiError | null>(null)
const answer = ref<RunAnswer | null>(null)
const cost = ref<number | null>(null)
const lang = ref<SnippetLang>('curl')

const origin = typeof location === 'undefined' ? '' : location.origin
const code = computed(() => token.value && namespace.value ? snippets(lang.value, { origin, token: token.value.token, namespace: namespace.value, tier: TEST_TIER }) : '')
const LANGS: { id: SnippetLang; label: string }[] = [{ id: 'curl', label: 'curl' }, { id: 'ts', label: 'TypeScript' }, { id: 'py', label: 'Python' }]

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

function requestId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const b = crypto.getRandomValues(new Uint8Array(16))
  b[6] = (b[6]! & 0x0f) | 0x40
  b[8] = (b[8]! & 0x3f) | 0x80
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

async function onCreate() {
  createError.value = null
  const name = resumedName ?? appName.value.trim()
  if (!name) {
    createError.value = new ApiError(0, 'missing', t('Give the app a name.'), '')
    return
  }
  creating.value = true
  try {
    // A retry after the key failed reuses the app made on the first try, so no empty app is left behind.
    if (!namespace.value) {
      const ns = freeName(slug(name))
      await api<Namespace>('/namespaces', { body: { name: ns } })
      namespace.value = ns
    }
    const ns = namespace.value
    token.value = await api<NewGatewayToken>('/tokens', {
      body: { label: name, actorType: 'human', actorId: props.user.id, allowedNamespaces: [ns] },
    })
  } catch (e) {
    if (e instanceof ApiError) createError.value = e
  } finally {
    creating.value = false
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
      <p v-else class="lead">{{ t('An app is anything that will use AI through this gateway, such as a chat on your website or a script. The gateway counts the calls and cost of each app apart.') }}</p>
      <form class="step-form" novalidate @submit.prevent="onCreate">
        <GwField v-if="!resumed" v-slot="{ id, describedBy, invalid }" :label="t('App name')" :hint="t('You can add more apps later.')" :error="createError">
          <input :id="id" v-model="appName" class="input" type="text" autocomplete="off" maxlength="100" required :aria-describedby="describedBy" :aria-invalid="invalid" @focus="onNameFocus">
        </GwField>
        <div class="actions">
          <GwButton variant="primary" type="submit" :busy="creating">{{ resumed ? t('Make a new access key') : t('Create app') }}</GwButton>
          <p v-if="resumed && createError" class="form-error" role="alert">{{ createError.message }} <span>{{ createError.fix }}</span></p>
        </div>
      </form>
    </template>

    <template v-else>
      <div class="secret">
        <div class="secret-head">
          <p><strong>{{ t('Access key for {app}', { app: token.label }) }}</strong></p>
          <GwCopy :text="token.token" :label="t('Copy access key')" />
        </div>
        <code class="secret-value">{{ token.token }}</code>
        <p class="save-note" role="note">{{ t('Copy this access key now and keep it somewhere safe. It is shown only once. Give it to whoever builds your app.') }}</p>
      </div>

      <div class="test">
        <p v-if="!answer">{{ t('Send a test message to check that everything works.') }}</p>
        <div v-if="!answer" class="actions">
          <GwButton variant="primary" :busy="calling" @click="onTest">{{ t('Send a test message') }}</GwButton>
        </div>
        <div aria-live="polite">
          <p v-if="callError" class="form-error" role="alert">{{ callError.message }} <span>{{ callError.fix }}</span></p>
          <div v-if="answer" class="answer">
            <p class="ok"><span class="dot ok" aria-hidden="true" /> {{ t('It works. The AI answered:') }}</p>
            <blockquote class="answer-text">{{ answer.output.text }}</blockquote>
            <p class="muted">{{ costLine }}</p>
          </div>
        </div>
      </div>

      <details class="dev">
        <summary>{{ t('Example code for your developer') }}</summary>
        <div class="code-block">
          <p class="muted">{{ t('Your developer needs the access key above and this gateway address: {address}', { address: origin }) }}</p>
          <div class="code-head">
            <div class="segmented" role="group" :aria-label="t('Code language')">
              <button v-for="l in LANGS" :key="l.id" type="button" :aria-pressed="lang === l.id" @click="onLang(l.id)">{{ l.label }}</button>
            </div>
            <GwCopy :text="code" :label="t('Copy code')" />
          </div>
          <pre><code>{{ code }}</code></pre>
          <p class="muted note">{{ t('The {tier} value is the model choice. It can be {list}. The Models page shows the model each one uses.', { tier: 'tier', list: TIERS.join(', ') }) }}</p>
          <p v-if="lang !== 'curl'" class="muted note">{{ t('Set GW_TOKEN to the access key above. Any OpenAI-compatible client works. The gateway reads the app name and the model choice from the headers.') }}</p>
        </div>
      </details>
    </template>

    <div v-if="done" class="actions">
      <GwButton variant="primary" @click="onDashboard">{{ t('Go to your dashboard') }}</GwButton>
      <span class="muted">{{ t('It shows what each app spends, day by day.') }}</span>
    </div>
  </div>
</template>

<style scoped>
.app-step { gap: 20px; }
.lead { max-width: 560px; }
.secret { display: grid; gap: 8px; padding: 16px; border-radius: var(--radius-card); background: var(--raised); }
.secret-head, .code-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.secret-value { font-family: var(--font-mono); font-size: 13px; word-break: break-all; user-select: all; }
.save-note { padding: 10px 12px; border-radius: var(--radius-control); background: var(--pill-warning-bg); color: var(--pill-warning-ink); }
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
</style>
