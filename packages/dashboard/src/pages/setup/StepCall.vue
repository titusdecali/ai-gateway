<script setup lang="ts">
import { t } from '../../i18n'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { api, ApiError, runCall, TIERS, type CallAttempt, type GatewayToken, type LogRow, type Namespace, type NewGatewayToken, type RunAnswer, type User } from '../../api'
import GwAttemptTrail from '../../components/GwAttemptTrail.vue'
import GwButton from '../../components/GwButton.vue'
import GwCopy from '../../components/GwCopy.vue'
import GwField from '../../components/GwField.vue'
import GwSelect, { type GwOption } from '../../components/GwSelect.vue'
import { count, DASH, duration, money, plural, shortTime } from '../../format'
import { snippets, type SnippetLang } from './snippets'

// Step 5: a token for the admin, shown once, with code that uses it, and a test call sent from
// this browser. The token value lives in this component only; it is gone when the page is left.
const props = defineProps<{ namespaces: Namespace[]; user: User; tokens: GatewayToken[] }>()
const emit = defineEmits<{ done: [] }>()

// The log row is written as the call ends. One quick second look covers a slow write.
const LOG_RETRY_MS = 600

const label = ref('Setup test')
const namespace = ref<string | null>(props.namespaces[0]?.name ?? null)
const tier = ref<string>('cheapest')
const creating = ref(false)
const createError = ref<ApiError | null>(null)
const token = ref<NewGatewayToken | null>(null)
const lang = ref<SnippetLang>('curl')

const calling = ref(false)
const callError = ref<ApiError | null>(null)
const answer = ref<RunAnswer | null>(null)
const logRow = ref<(LogRow & { attempts: CallAttempt[] }) | null>(null)
const logMissing = ref(false)

watch(() => props.namespaces, (list) => { if (!namespace.value && list[0]) namespace.value = list[0].name })

const namespaceOptions = computed<GwOption[]>(() => props.namespaces.map((n) => ({ value: n.name, label: n.name })))
const tierOptions: GwOption[] = TIERS.map((id) => ({ value: id, label: id }))
const origin = typeof location === 'undefined' ? '' : location.origin
const code = computed(() => token.value && namespace.value ? snippets(lang.value, { origin, token: token.value.token, namespace: namespace.value, tier: tier.value }) : '')
const LANGS: { id: SnippetLang; label: string }[] = [{ id: 'curl', label: 'curl' }, { id: 'ts', label: 'TypeScript' }, { id: 'py', label: 'Python' }]

/** A UUID for the request_id. randomUUID needs a secure page; plain HTTP on another host falls back. */
function requestId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const b = crypto.getRandomValues(new Uint8Array(16))
  b[6] = (b[6]! & 0x0f) | 0x40
  b[8] = (b[8]! & 0x3f) | 0x80
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('') // taste-skill-ignore: hex bytes of a UUID, not a label
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

async function onCreate() {
  if (!namespace.value) return
  creating.value = true
  createError.value = null
  try {
    token.value = await api<NewGatewayToken>('/tokens', {
      body: { label: label.value.trim(), actorType: 'human', actorId: props.user.id, allowedNamespaces: [namespace.value] },
    })
  } catch (e) {
    if (e instanceof ApiError) createError.value = e
  } finally {
    creating.value = false
  }
}

async function findLog(id: string, ns: string): Promise<(LogRow & { attempts: CallAttempt[] }) | null> {
  for (let tries = 0; tries < 2; tries++) {
    const page = await api<{ rows: LogRow[] }>('/logs', { query: { q: id, namespace_exact: ns, limit: 1 } })
    const row = page.rows.find((r) => r.request_id === id)
    if (row) return api<LogRow & { attempts: CallAttempt[] }>(`/logs/${encodeURIComponent(row.id)}`)
    await new Promise((r) => setTimeout(r, LOG_RETRY_MS))
  }
  return null
}

async function onTestCall() {
  if (!token.value || !namespace.value) return
  const id = requestId()
  const ns = namespace.value
  calling.value = true
  callError.value = null
  answer.value = null
  logRow.value = null
  logMissing.value = false
  try {
    answer.value = await runCall(token.value.token, {
      envelope_version: '1', namespace: ns, tier: tier.value, request_id: id,
      input: { messages: [{ role: 'user', content: 'Say hello in five words.' }] },
    })
  } catch (e) {
    if (e instanceof ApiError) callError.value = e
  }
  try {
    logRow.value = await findLog(id, ns)
    logMissing.value = logRow.value === null
  } catch {
    logMissing.value = true
  } finally {
    calling.value = false
  }
  if (answer.value) emit('done')
}

function onLang(id: SnippetLang) {
  lang.value = id
}

onBeforeUnmount(() => { token.value = null })
</script>

<template>
  <div class="step-form wide">
    <p v-if="tokens.length > 0 && !token" class="muted">
      {{ t('This gateway has {tokens}. A token is shown only once, when it is made, so make a new one here for the test call.', { tokens: plural(tokens.length, 'token') }) }}
    </p>

    <form v-if="!token" class="step-form" novalidate @submit.prevent="onCreate">
      <div class="pair">
        <GwField v-slot="{ id }" :label="t('Token label')">
          <input :id="id" v-model="label" class="input" type="text" autocomplete="off" maxlength="200">
        </GwField>
        <GwField v-slot="{ id, describedBy }" :label="t('Namespace')" :hint="t('The token can call in this namespace only.')">
          <GwSelect :id="id" v-model="namespace" :options="namespaceOptions" :placeholder="t('Choose a namespace')" :aria-describedby="describedBy" />
        </GwField>
      </div>
      <p v-if="createError" class="form-error" role="alert">{{ createError.message }} <span>{{ createError.fix }}</span></p>
      <div class="actions">
        <GwButton variant="primary" type="submit" :busy="creating" :disabled="!namespace">{{ t('Make token') }}</GwButton>
        <span class="muted">{{ t('A token for you, {name}, with no cap and no expiry.', { name: user.name }) }}</span>
      </div>
    </form>

    <template v-else>
      <div class="secret">
        <div class="secret-head">
          <p><strong>{{ t('Your token') }}</strong> <span class="muted">{{ t('This is the only time it is shown. Copy it now.') }}</span></p>
          <GwCopy :text="token.token" label="Copy token" />
        </div>
        <code class="secret-value">{{ token.token }}</code>
      </div>

      <div class="code-block">
        <div class="code-head">
          <div class="segmented" role="group" :aria-label="t('Code language')">
            <button v-for="l in LANGS" :key="l.id" type="button" :aria-pressed="lang === l.id" @click="onLang(l.id)">{{ l.label }}</button>
          </div>
          <GwCopy :text="code" label="Copy code" />
        </div>
        <pre><code>{{ code }}</code></pre>
        <p v-if="lang !== 'curl'" class="muted note">{{ t('Set GW_TOKEN to the token above. Any OpenAI-compatible client works: the gateway reads the namespace and the tier from the headers.') }}</p>
      </div>

      <div class="test-row">
        <GwField v-slot="{ id }" :label="t('Tier')">
          <GwSelect :id="id" v-model="tier" :options="tierOptions" />
        </GwField>
        <GwButton variant="primary" :busy="calling" @click="onTestCall">{{ t('Send a test call') }}</GwButton>
      </div>

      <div aria-live="polite" class="call-result">
        <p v-if="callError" class="form-error" role="alert">{{ callError.message }} <span>{{ callError.fix }}</span></p>
        <div v-if="answer" class="answer">
          <p class="answer-label muted">{{ t('The answer from') }} <span class="mono">{{ answer.model }}</span></p>
          <p class="answer-text">{{ answer.output.text }}</p>
        </div>
        <div v-if="logRow" class="log">
          <p class="answer-label muted">{{ t('The log row for this call') }}</p>
          <dl class="log-row">
            <div><dt>{{ t('Time') }}</dt><dd class="num">{{ shortTime(logRow.time) }}</dd></div>
            <div><dt>{{ t('Namespace') }}</dt><dd class="mono">{{ logRow.namespace ?? DASH }}</dd></div>
            <div><dt>{{ t('Status') }}</dt><dd><span class="pill" :class="logRow.status === 'ok' ? 'pos' : 'neg'">{{ logRow.status }}</span></dd></div>
            <div><dt>{{ t('Tokens') }}</dt><dd class="num">{{ t('{input} in, {output} out', { input: count(logRow.input_tokens), output: count(logRow.output_tokens) }) }}</dd></div>
            <div><dt>{{ t('Cost') }}</dt><dd class="num money">{{ money(logRow.cost_usd) }}</dd></div>
            <div><dt>{{ t('Latency') }}</dt><dd class="num">{{ duration(logRow.latency_ms) }}</dd></div>
          </dl>
          <div class="trail-row">
            <span class="muted">{{ t('Attempts') }}</span>
            <GwAttemptTrail :attempts="logRow.attempts" />
          </div>
        </div>
        <p v-else-if="logMissing" class="muted">{{ t('The log row has not been written yet. It shows in Logs once the gateway writes it.') }}</p>
      </div>
    </template>
  </div>
</template>

<style scoped>
.secret { display: grid; gap: 8px; padding: 16px; border-radius: var(--radius-card); background: var(--raised); }
.secret-head, .code-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.secret-value { font-family: var(--font-mono); font-size: 13px; word-break: break-all; user-select: all; }
.code-block { display: grid; gap: 8px; }
pre { margin: 0; padding: 16px; overflow: auto; border: 1px solid var(--border); border-radius: var(--radius-card); background: var(--surface); }
pre code { font-family: var(--font-mono); font-size: 13px; line-height: 20px; white-space: pre; }
.note { font-size: var(--fs-small); }
.test-row { display: flex; align-items: flex-end; gap: 12px; flex-wrap: wrap; }
.test-row .field { width: 200px; }
.test-row .btn { height: var(--field-height); }
.call-result { display: grid; gap: 16px; }
.call-result:empty { display: none; }
.answer, .log { display: grid; gap: 8px; }
.answer-label { font-size: var(--fs-small); }
.answer-text { font-size: var(--fs-section); line-height: 24px; }
.log-row { display: grid; grid-template-columns: repeat(6, minmax(0, auto)); gap: 4px 24px; margin: 0; }
.log-row div { display: grid; gap: 2px; }
.log-row dt { color: var(--muted); font-size: var(--fs-small); }
.log-row dd { margin: 0; white-space: nowrap; }
.money { font-weight: 700; }
.trail-row { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; padding-top: 4px; }
.trail-row > .muted { font-size: var(--fs-small); }
@media (max-width: 860px) {
  .log-row { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px 16px; }
}
@media (max-width: 480px) {
  .log-row { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .test-row .field { width: 100%; }
  .test-row .btn { width: 100%; }
}
</style>
