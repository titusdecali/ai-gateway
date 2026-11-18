<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { api, ApiError, type CatalogModel, type Namespace, type Page } from '../api'
import GwButton from '../components/GwButton.vue'
import GwEmpty from '../components/GwEmpty.vue'
import GwField from '../components/GwField.vue'
import GwPanel from '../components/GwPanel.vue'
import GwSelect, { type GwOption } from '../components/GwSelect.vue'
import GwShell from '../components/GwShell.vue'
import { count, duration, plural } from '../format'
import {
  defaultAction, emptyRuleForm, formFromRule, KIND_HELP, KIND_LABEL, missingFields, PATTERN_FLAGS, reorder, RULE_KINDS, ruleBody,
  scopeText, sendMove, settingsSummary,
  type JudgeAnswer, type JudgeSettings, type Rule, type RuleAction, type RuleForm, type RuleKind, type RuleTestResult,
} from '../rule-form'
import { toast } from '../toast'
import './config-pages.css'

// Rules. The screen's question: "What does the rule block stop?"
// From the top: the master switch with its state in words; a warning when judged rules have no
// judge model; the rules in run order (drag a row, or use its up and down buttons, to reorder);
// the judge settings; and the test box, which runs a pasted prompt through the rules without
// calling a model.
//
// Layout at 1440: the canvas is 1120 wide. The rule list and the judge settings share the left
// column, the test box takes the right: 7fr + 12 + 5fr = 646 + 12 + 462 = 1120.

const route = useRoute()
const router = useRouter()

// ---- data
const rules = ref<Rule[]>([])
const loading = ref(true)
const loadError = ref<ApiError | null>(null)
const blockOn = ref<boolean | null>(null)
const judge = ref<JudgeAnswer | null>(null)
const judgeError = ref<ApiError | null>(null)
const models = ref<CatalogModel[]>([])
const namespaces = ref<string[]>([])
const pickersLoading = ref(true)

const asError = (e: unknown, what: string) => (e instanceof ApiError ? e : new ApiError(0, 'unknown', `The ${what} did not load.`, 'Try again.'))

async function loadRules() {
  loading.value = true
  loadError.value = null
  try {
    const [list, on] = await Promise.all([api<{ rules: Rule[] }>('/rules'), api<{ enabled: boolean }>('/rules/enabled')])
    rules.value = list.rules
    blockOn.value = on.enabled
  } catch (e) {
    loadError.value = asError(e, 'rules')
  } finally {
    loading.value = false
  }
}

async function loadJudge() {
  judgeError.value = null
  try {
    judge.value = await api<JudgeAnswer>('/rules/judge')
  } catch (e) {
    judgeError.value = asError(e, 'judge settings')
  }
}

async function loadPickers() {
  // The model and namespace pickers. A failure leaves them empty; the test box says so.
  const [m, n] = await Promise.allSettled([
    api<{ models: CatalogModel[] }>('/models', { query: { status: 'active' } }),
    api<Page<Namespace>>('/namespaces', { query: { limit: 200 } }),
  ])
  pickersLoading.value = false
  if (m.status === 'fulfilled') models.value = m.value.models
  if (n.status === 'fulfilled') namespaces.value = n.value.items.map((x) => x.name)
  if (!test.namespace && namespaces.value[0]) test.namespace = namespaces.value[0]
  if (!test.model && models.value[0]) test.model = models.value[0].id
}

onMounted(() => {
  void loadRules()
  void loadJudge()
  void loadPickers()
})

// ---- title row and master switch
const onRules = computed(() => rules.value.filter((r) => r.enabled))
const judgedRules = computed(() => rules.value.filter((r) => r.kind === 'judged' && r.enabled))
const judgeMissing = computed(() => judge.value !== null && judge.value.settings.model === null && judgedRules.value.length > 0)
/** A saved judge model the gateway no longer offers (retired, or from a provider the chat judge cannot use). */
const judgeUnusable = computed(() => {
  const s = judge.value?.settings
  return !!s && s.model !== null && !judge.value!.models.some((m) => m.id === s.model)
})

const finding = computed(() => {
  if (loading.value || blockOn.value === null) return 'The checks every call passes before it reaches a model.'
  if (rules.value.length === 0) return 'No rules yet. Calls go straight to their model.'
  const blocking = onRules.value.filter((r) => r.action === 'block').length
  const flagging = onRules.value.length - blocking
  if (!blockOn.value) return `${plural(onRules.value.length, 'rule')} on, waiting for the rule block: ${count(blocking)} would block calls, ${count(flagging)} would flag them.`
  return `${plural(onRules.value.length, 'rule')} on: ${count(blocking)} block${blocking === 1 ? 's' : ''} calls, ${count(flagging)} flag${flagging === 1 ? 's' : ''} them.`
})

const masterNote = computed(() => {
  if (blockOn.value === null) return 'Reading the switch…'
  if (blockOn.value) return 'Every call is checked against the rules that are on, in the order below.'
  return rules.value.length ? 'No call is checked. The rules below wait until you turn it on.' : 'No call is checked.'
})
const switching = ref(false)
const switchNote = ref('')
async function onBlockToggle() {
  const next = !blockOn.value
  switching.value = true
  try {
    await api('/rules/enabled', { method: 'PUT', body: { enabled: next } })
    blockOn.value = next
    switchNote.value = next ? 'Turned on. New calls are checked from now.' : 'Turned off. New calls are not checked.'
  } catch (e) {
    switchNote.value = e instanceof ApiError ? `${e.message} ${e.fix}` : 'The switch did not change.'
  } finally {
    switching.value = false
  }
}

// ---- rule list and reorder
const ruleName = (id: string) => (id === 'judge' ? 'The judge' : rules.value.find((r) => r.id === id)?.name ?? 'A deleted rule')
const moveNote = ref('')
const moving = ref(false)

async function moveBy(r: Rule, delta: number) {
  if (moving.value) return
  const ids = rules.value.map((x) => x.id)
  const before = rules.value
  const target = ids.indexOf(r.id) + delta
  if (target < 0 || target >= ids.length) return
  moving.value = true
  rules.value = reorder(rules.value, r.id, target + 1)
  try {
    const position = await sendMove(ids, r.id, delta)
    if (position !== null) moveNote.value = `${r.name} moved to position ${position} of ${ids.length}.`
  } catch (e) {
    rules.value = before
    moveNote.value = e instanceof ApiError ? `${e.message} ${e.fix}` : 'The rule did not move.'
  } finally {
    moving.value = false
  }
}
function onUp(r: Rule) { void moveBy(r, -1) }
function onDown(r: Rule) { void moveBy(r, 1) }

// Pointer drag: drop a row on another row to take its place.
const dragId = ref<string | null>(null)
const overId = ref<string | null>(null)
function onDragStart(e: DragEvent, r: Rule) {
  dragId.value = r.id
  e.dataTransfer?.setData('text/plain', r.id)
  if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'
}
function onDragOver(e: DragEvent, r: Rule) {
  if (!dragId.value) return
  e.preventDefault()
  overId.value = r.id
}
function onDragEnd() {
  dragId.value = null
  overId.value = null
}
function onDrop(e: DragEvent, r: Rule) {
  e.preventDefault()
  const from = rules.value.findIndex((x) => x.id === dragId.value)
  const to = rules.value.findIndex((x) => x.id === r.id)
  const moved = rules.value[from]
  onDragEnd()
  if (moved && from !== to) void moveBy(moved, to - from)
}

const toggling = ref<string | null>(null)
async function onToggle(r: Rule) {
  toggling.value = r.id
  try {
    await api(`/rules/${encodeURIComponent(r.id)}`, { method: 'PATCH', body: { enabled: !r.enabled } })
    r.enabled = !r.enabled
    toast(`${r.name} is ${r.enabled ? 'on' : 'off'}`)
  } catch (e) {
    toast(e instanceof ApiError ? e.message : 'The rule did not change.', 'error')
  } finally {
    toggling.value = null
  }
}

// ---- the rule panel (?rule=<id> or ?rule=new)
const form = reactive<RuleForm>(emptyRuleForm())
const formError = ref<ApiError | string | null>(null)
const saving = ref(false)
const confirmDelete = ref(false)
const deleting = ref(false)
const scopeAll = ref(true)
const openId = computed(() => (typeof route.query.rule === 'string' ? route.query.rule : null))
const editing = computed(() => (openId.value && openId.value !== 'new' ? rules.value.find((r) => r.id === openId.value) ?? null : null))
const panelOpen = computed(() => openId.value === 'new' || editing.value !== null)

function fillForm() {
  Object.assign(form, editing.value ? formFromRule(editing.value) : emptyRuleForm())
  scopeAll.value = form.scopeNamespace === ''
  formError.value = null
  confirmDelete.value = false
}
// Refill only when another rule opens, so a late list load never wipes what is being typed.
watch([openId, () => editing.value?.id], fillForm, { immediate: true })

function openPanel(id: string) { void router.replace({ query: { ...route.query, rule: id } }) }
function onNew() { openPanel('new') }
function onOpen(r: Rule) { openPanel(r.id) }
function onClosePanel() { void router.replace({ query: { ...route.query, rule: undefined } }) }

const kindOptions: GwOption[] = RULE_KINDS.map((k) => ({ value: k, label: KIND_LABEL[k] }))
function setKind(v: string) {
  const kind = v as RuleKind
  // A new rule takes the kind's starting action. A judged rule starts at "flag".
  if (!editing.value || kind === 'judged') form.action = defaultAction(kind)
  form.kind = kind
}
function setAction(a: RuleAction) { form.action = a }
function setScopeAll(all: boolean) {
  scopeAll.value = all
  if (all) form.scopeNamespace = ''
}
function toggleFlag(flag: string) {
  form.flags = form.flags.includes(flag) ? form.flags.replace(flag, '') : [...form.flags, flag].sort().join('')
}

const modelOptions = computed<GwOption[]>(() => models.value.filter((m) => !form.models.includes(m.id)).map((m) => ({ value: m.id, label: m.id })))
function addModel(id: string) { if (!form.models.includes(id)) form.models.push(id) }
function removeModel(id: string) { form.models = form.models.filter((m) => m !== id) }

async function onSave() {
  formError.value = null
  const gaps = missingFields(form)
  if (!scopeAll.value && form.scopeNamespace.trim() === '') gaps.push('the namespace')
  if (gaps.length) { formError.value = `Add ${gaps.join(', ')}.`; return }
  saving.value = true
  try {
    const body = ruleBody(form)
    if (editing.value) await api(`/rules/${encodeURIComponent(editing.value.id)}`, { method: 'PATCH', body })
    else await api('/rules', { body })
    toast(`Saved ${body.name}`)
    onClosePanel()
    await loadRules()
  } catch (e) {
    formError.value = e instanceof ApiError ? e : 'The rule was not saved.'
  } finally {
    saving.value = false
  }
}
function onAskDelete() { confirmDelete.value = true }
function onKeep() { confirmDelete.value = false }
async function onDelete() {
  const r = editing.value
  if (!r) return
  deleting.value = true
  try {
    await api(`/rules/${encodeURIComponent(r.id)}`, { method: 'DELETE' })
    toast(`Deleted ${r.name}`)
    onClosePanel()
    await loadRules()
  } catch (e) {
    formError.value = e instanceof ApiError ? e : 'The rule was not deleted.'
  } finally {
    deleting.value = false
  }
}

// ---- judge settings (?judge=1 opens the panel)
const NONE = 'none'
const judgeOpen = computed(() => route.query.judge === '1')
const jForm = reactive({ adapter: 'chat' as JudgeSettings['adapter'], model: NONE, secondModel: NONE, low: '', high: '', timeoutMs: '', onFailure: 'flag' as JudgeSettings['onFailure'] })
const jError = ref<ApiError | string | null>(null)
const jSaving = ref(false)
function fillJudge() {
  const s = judge.value?.settings
  if (!s) return
  Object.assign(jForm, {
    adapter: s.adapter, model: s.model ?? NONE, secondModel: s.secondModel ?? NONE,
    low: String(s.low), high: String(s.high), timeoutMs: String(s.timeoutMs), onFailure: s.onFailure,
  })
  jError.value = null
}
watch([judgeOpen, judge], fillJudge, { immediate: true })
const judgeOptions = computed<GwOption[]>(() => [
  { value: NONE, label: 'None', hint: 'judged rules are skipped' },
  ...(judge.value?.models ?? []).map((m) => ({
    value: m.id, label: m.id,
    disabled: jForm.adapter === 'jev' && m.provider !== 'openrouter',
  })),
])
const secondOptions = computed<GwOption[]>(() => [
  { value: NONE, label: 'None', hint: 'an unsure answer flags the call' },
  ...(judge.value?.models ?? []).map((m) => ({ value: m.id, label: m.id })),
])
const modelName = (id: string | null) => id ?? 'None'
const judgeHint = computed(() => {
  if (judge.value && judge.value.models.length === 0) return 'No model can judge yet. Approve an active model from a provider other than Anthropic on the Models page.'
  if (judgeUnusable.value && jForm.model === judge.value?.settings.model) return `The saved model, ${jForm.model}, is not in this list. Pick one that is.`
  return 'Only active models that speak the chat format are listed.'
})
const FAILURE_TEXT = { flag: 'Flag the call', block: 'Block the call' } as const

function onOpenJudge() { void router.replace({ query: { ...route.query, judge: '1' } }) }
function onCloseJudge() { void router.replace({ query: { ...route.query, judge: undefined } }) }
function setAdapter(a: JudgeSettings['adapter']) { jForm.adapter = a }
function setFailure(f: JudgeSettings['onFailure']) { jForm.onFailure = f }
function setJudgeModel(v: string) { jForm.model = v }
function setSecondModel(v: string) { jForm.secondModel = v }

async function onSaveJudge() {
  jError.value = null
  const low = Number(jForm.low)
  const high = Number(jForm.high)
  const timeoutMs = Number(jForm.timeoutMs.replace(/[,\s]/g, ''))
  if (!(low >= 0 && high <= 1 && low < high)) { jError.value = 'The unsure band needs 0 ≤ low < high ≤ 1.'; return }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 200 || timeoutMs > 30000) { jError.value = 'The time limit is a whole number from 200 to 30,000 ms.'; return }
  const body: JudgeSettings = {
    adapter: jForm.adapter, model: jForm.model === NONE ? null : jForm.model, secondModel: jForm.secondModel === NONE ? null : jForm.secondModel,
    low, high, timeoutMs, onFailure: jForm.onFailure,
  }
  jSaving.value = true
  try {
    await api('/rules/judge', { method: 'PUT', body })
    if (judge.value) judge.value = { ...judge.value, settings: body }
    toast(body.model ? `Judge set to ${body.model}` : 'Judge settings saved')
    onCloseJudge()
  } catch (e) {
    jError.value = e instanceof ApiError ? e : 'The judge settings were not saved.'
  } finally {
    jSaving.value = false
  }
}

// ---- test box
const test = reactive({ prompt: '', namespace: '', model: '', purpose: '' })
const testing = ref(false)
const testResult = ref<RuleTestResult | null>(null)
const testError = ref<ApiError | string | null>(null)
const nsOptions = computed<GwOption[]>(() => namespaces.value.map((n) => ({ value: n, label: n })))
const testModelOptions = computed<GwOption[]>(() => models.value.map((m) => ({ value: m.id, label: m.id })))
const hasJudged = computed(() => judgedRules.value.length > 0)
/** The rules that are on and cover the namespace the test ran in: no scope, or a prefix of it. */
const testedNs = ref('')
const testScopeAt = computed(() => onRules.value.filter((r) => r.scopeNamespace === null || testedNs.value === r.scopeNamespace || testedNs.value.startsWith(`${r.scopeNamespace}.`)))
function setTestNs(v: string) { test.namespace = v }
function setTestModel(v: string) { test.model = v }

async function onRunTest() {
  testError.value = null
  const missing = [test.prompt.trim() === '' && 'a prompt', !test.namespace && 'a namespace', !test.model && 'a model'].filter(Boolean)
  if (missing.length) { testError.value = `Add ${missing.join(', ')}.`; return }
  testing.value = true
  try {
    testedNs.value = test.namespace
    testResult.value = await api<RuleTestResult>('/rules/test', {
      body: {
        namespace: test.namespace, model: test.model, purpose: test.purpose.trim() || null, maxOutputTokens: null,
        messages: [{ role: 'user', content: test.prompt }],
      },
    })
  } catch (e) {
    testResult.value = null
    testError.value = e instanceof ApiError ? e : 'The test did not run.'
  } finally {
    testing.value = false
  }
}

const hitKind = (k: RuleKind | 'judge') => (k === 'judge' ? 'Judge' : KIND_LABEL[k])
function hitNote(h: RuleTestResult['hits'][number]): string {
  const parts: string[] = []
  if (h.p_yes !== undefined) parts.push(`judge said ${Math.round(h.p_yes * 100)}% yes`)
  if (h.note) parts.push(h.note.replace(/_/g, ' '))
  return parts.join(' · ')
}

function onRetry() {
  void loadRules()
  void loadJudge()
}
</script>

<template>
  <GwShell>
    <div class="cfg">
      <header class="title-row">
        <div>
          <h1>Rules</h1>
          <p class="sub">{{ finding }}</p>
        </div>
        <GwButton variant="primary" @click="onNew">New rule</GwButton>
      </header>

      <div v-if="loadError" class="panel block-error" role="alert">
        <p><span class="err-dot" aria-hidden="true" />{{ loadError.message }} <span class="muted">{{ loadError.fix }}</span></p>
        <button type="button" class="card-link" @click="onRetry">Retry</button>
      </div>

      <section v-else class="panel master" aria-labelledby="master-title">
        <div class="master-text">
          <h2 id="master-title">
            <span v-if="blockOn === null" class="skeleton line" />
            <template v-else>The rule block is {{ blockOn ? 'on' : 'off' }}</template>
          </h2>
          <p class="muted" aria-live="polite">
            {{ switchNote || masterNote }}
          </p>
        </div>
        <input
          type="checkbox" role="switch" class="switch" :checked="blockOn === true" :disabled="blockOn === null || switching"
          aria-labelledby="master-title" @change="onBlockToggle"
        />
      </section>

      <div v-if="judgeMissing" class="notice" role="status">
        <p>{{ plural(judgedRules.length, 'judged rule') }} {{ judgedRules.length === 1 ? 'is' : 'are' }} skipped: no judge model is chosen. Calls in {{ judgedRules.length === 1 ? 'its' : 'their' }} scope are flagged “judge not configured”.</p>
        <button type="button" class="card-link" @click="onOpenJudge">Choose a judge model</button>
      </div>

      <div v-else-if="judgeUnusable && judgedRules.length" class="notice" role="status">
        <p>The judge model {{ judge?.settings.model }} cannot judge: it is not active, or its provider does not speak the chat format. Judged rules fail and follow “if the judge fails”.</p>
        <button type="button" class="card-link" @click="onOpenJudge">Choose another</button>
      </div>

      <div class="rules-grid">
        <div class="col">
          <section class="panel" aria-labelledby="list-title">
            <header>
              <h2 id="list-title">Run order</h2>
              <span class="meta">The first rule that blocks stops the call.</span>
            </header>
            <ol v-if="loading" class="rule-list" aria-busy="true">
              <li v-for="i in 4" :key="i" class="rule-row"><span class="skeleton line wide" /></li>
            </ol>
            <p v-else-if="loadError" class="muted">The rule list did not load. Use Retry above.</p>
            <GwEmpty v-else-if="rules.length === 0" text="No rules yet. Add one to check calls before they reach a model.">
              <GwButton variant="outline" @click="onNew">New rule</GwButton>
            </GwEmpty>
            <ol v-else class="rule-list">
              <li
                v-for="(r, i) in rules" :key="r.id" class="rule-row" :class="{ off: !r.enabled, over: overId === r.id && dragId !== r.id, dragging: dragId === r.id }"
                draggable="true" @dragstart="onDragStart($event, r)" @dragover="onDragOver($event, r)" @drop="onDrop($event, r)" @dragend="onDragEnd"
              >
                <svg class="grip" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 4h.01M10 4h.01M6 8h.01M10 8h.01M6 12h.01M10 12h.01" /></svg>
                <span class="rank num" aria-hidden="true">{{ i + 1 }}</span>
                <div class="rule-main">
                  <button type="button" class="rule-open" @click="onOpen(r)">{{ r.name }}</button>
                  <span class="rule-sub">{{ KIND_LABEL[r.kind] }} · {{ scopeText(r.scopeNamespace) }}<template v-if="settingsSummary(r)"> · <span :class="{ code: r.kind === 'deny_pattern' }">{{ settingsSummary(r) }}</span></template></span>
                </div>
                <span class="pill" :class="{ neg: r.action === 'block' }">{{ r.action === 'block' ? 'Block' : 'Flag' }}</span>
                <input
                  type="checkbox" role="switch" class="switch" :checked="r.enabled" :disabled="toggling === r.id"
                  :aria-label="`${r.name} is ${r.enabled ? 'on' : 'off'}`" @change="onToggle(r)"
                />
                <span class="move">
                  <button type="button" class="btn ghost icon" :disabled="i === 0 || moving" :aria-label="`Move ${r.name} up`" @click="onUp(r)">
                    <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 10l4-4 4 4" /></svg>
                  </button>
                  <button type="button" class="btn ghost icon" :disabled="i === rules.length - 1 || moving" :aria-label="`Move ${r.name} down`" @click="onDown(r)">
                    <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4" /></svg>
                  </button>
                </span>
              </li>
            </ol>
            <p class="visually-hidden" aria-live="polite">{{ moveNote }}</p>
          </section>

          <section class="panel" aria-labelledby="judge-title">
            <header class="judge-head">
              <h2 id="judge-title">Judge</h2>
              <GwButton variant="outline" :disabled="!judge" @click="onOpenJudge">Edit</GwButton>
            </header>
            <div v-if="judgeError" class="block-error inline" role="alert">
              <p><span class="err-dot" aria-hidden="true" />{{ judgeError.message }}</p>
              <button type="button" class="card-link" @click="onRetry">Retry</button>
            </div>
            <dl v-else class="kv judge-kv">
              <div class="kv-row"><dt class="k">Judge model</dt><dd class="v" :class="{ muted: !judge?.settings.model }"><span v-if="!judge" class="skeleton line" /><template v-else>{{ modelName(judge.settings.model) }}</template></dd></div>
              <div class="kv-row"><dt class="k">Second judge</dt><dd class="v" :class="{ muted: !judge?.settings.secondModel }"><span v-if="!judge" class="skeleton line" /><template v-else>{{ modelName(judge.settings.secondModel) }}</template></dd></div>
              <div class="kv-row"><dt class="k">Unsure between</dt><dd class="v num"><span v-if="!judge" class="skeleton line" /><template v-else>{{ judge.settings.low }} and {{ judge.settings.high }}</template></dd></div>
              <div class="kv-row"><dt class="k">Time limit</dt><dd class="v num"><span v-if="!judge" class="skeleton line" /><template v-else>{{ duration(judge.settings.timeoutMs) }}</template></dd></div>
              <div class="kv-row"><dt class="k">If the judge fails</dt><dd class="v"><span v-if="!judge" class="skeleton line" /><template v-else>{{ FAILURE_TEXT[judge.settings.onFailure] }}</template></dd></div>
            </dl>
          </section>
        </div>

        <section class="panel test" aria-labelledby="test-title">
          <header>
            <h2 id="test-title">Test a prompt</h2>
          </header>
          <form class="test-form" novalidate @submit.prevent="onRunTest">
            <GwField label="Prompt" hint="Checked as one user message. No model is called.">
              <template #default="{ id, describedBy }">
                <textarea :id="id" v-model="test.prompt" class="input" rows="5" :aria-describedby="describedBy" />
              </template>
            </GwField>
            <div class="field-pair">
              <GwField label="Namespace">
                <template #default="{ id }">
                  <GwSelect :id="id" :model-value="test.namespace || null" :options="nsOptions" :placeholder="pickersLoading ? 'Loading…' : 'No namespaces'" @update:model-value="setTestNs" />
                </template>
              </GwField>
              <GwField label="Model">
                <template #default="{ id }">
                  <GwSelect :id="id" :model-value="test.model || null" :options="testModelOptions" :placeholder="pickersLoading ? 'Loading…' : 'No active models'" @update:model-value="setTestModel" />
                </template>
              </GwField>
            </div>
            <GwField label="Purpose" hint="Optional. Only a “Require a purpose” rule reads it.">
              <template #default="{ id, describedBy }">
                <input :id="id" v-model="test.purpose" class="input" autocomplete="off" :aria-describedby="describedBy" />
              </template>
            </GwField>
            <div class="run-row">
              <GwButton type="submit" variant="outline" :busy="testing">Run test</GwButton>
              <p class="cost-note">{{ hasJudged ? 'Judged rules ask the judge model, so a run may cost a little.' : 'Without judged rules, a run costs nothing.' }}</p>
            </div>
          </form>

          <div class="result" aria-live="polite">
            <p v-if="testError" class="form-error" role="alert">
              {{ typeof testError === 'string' ? testError : testError.message }} <span v-if="typeof testError !== 'string'" class="fix">{{ testError.fix }}</span>
            </p>
            <template v-else-if="testResult">
              <p class="verdict">
                <span class="pill" :class="testResult.blockedBy ? 'neg' : 'pos'">{{ testResult.blockedBy ? 'Would block' : 'Would pass' }}</span>
                <span v-if="testResult.blockedBy">by {{ ruleName(testResult.blockedBy) }}</span>
                <span class="took num">{{ duration(testResult.ms) }}</span>
              </p>
              <p class="muted small">
                Checked against {{ plural(testScopeAt.length, 'rule') }} that cover{{ testScopeAt.length === 1 ? 's' : '' }} {{ testedNs }}.
                <template v-if="!blockOn">The rule block is off, so real calls are not checked yet.</template>
              </p>
              <ul v-if="testResult.hits.length" class="hits">
                <li v-for="(h, i) in testResult.hits" :key="i" class="hit">
                  <span class="hit-main">
                    <span class="hit-name">{{ ruleName(h.rule_id) }}</span>
                    <span class="rule-sub">{{ hitKind(h.kind) }}<template v-if="hitNote(h)"> · {{ hitNote(h) }}</template></span>
                  </span>
                  <span class="pill" :class="{ neg: h.action === 'block' }">{{ h.action === 'block' ? 'Block' : 'Flag' }}</span>
                </li>
              </ul>
              <p v-else class="muted small">No rule hit this prompt.</p>
            </template>
            <p v-else class="muted small">Results show which rules hit, which one would block, and how long the check took.</p>
          </div>
        </section>
      </div>

      <!-- Rule panel -->
      <GwPanel :open="panelOpen" :title="editing ? 'Edit rule' : 'New rule'" @close="onClosePanel">
        <form id="rule-form" class="rule-form" novalidate @submit.prevent="onSave">
          <GwField label="Name">
            <template #default="{ id }">
              <input :id="id" v-model="form.name" class="input" maxlength="100" autocomplete="off" />
            </template>
          </GwField>
          <GwField label="Kind" :hint="KIND_HELP[form.kind]">
            <template #default="{ id, describedBy }">
              <GwSelect :id="id" :model-value="form.kind" :options="kindOptions" :aria-describedby="describedBy" @update:model-value="setKind" />
            </template>
          </GwField>

          <!-- one form per kind -->
          <div v-if="form.kind === 'allow_models' || form.kind === 'deny_models'" class="field">
            <span id="models-label" class="label">Models</span>
            <ul v-if="form.models.length" class="chips" aria-labelledby="models-label">
              <li v-for="m in form.models" :key="m" class="chip">
                <span>{{ m }}</span>
                <button type="button" class="chip-x" :aria-label="`Remove ${m}`" @click="removeModel(m)">
                  <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 5l6 6M11 5l-6 6" /></svg>
                </button>
              </li>
            </ul>
            <GwSelect :model-value="null" :options="modelOptions" placeholder="Add a model" aria-labelledby="models-label" @update:model-value="addModel" />
          </div>
          <GwField v-else-if="form.kind === 'max_input_tokens' || form.kind === 'max_output_tokens'" label="Token limit" hint="A whole number. Calls over it hit the rule.">
            <template #default="{ id, describedBy }">
              <input :id="id" v-model="form.limit" class="input num limit" inputmode="numeric" autocomplete="off" :aria-describedby="describedBy" />
            </template>
          </GwField>
          <template v-else-if="form.kind === 'deny_pattern'">
            <GwField label="Pattern" hint="A JavaScript regular expression, without the slashes.">
              <template #default="{ id, describedBy }">
                <input :id="id" v-model="form.pattern" class="input mono" spellcheck="false" autocomplete="off" :aria-describedby="describedBy" />
              </template>
            </GwField>
            <fieldset class="flags">
              <legend class="label">Options</legend>
              <label v-for="f in PATTERN_FLAGS" :key="f.flag" class="check">
                <input type="checkbox" :checked="form.flags.includes(f.flag)" @change="toggleFlag(f.flag)" />
                <span>{{ f.label }}</span>
              </label>
            </fieldset>
          </template>
          <GwField v-else-if="form.kind === 'judged'" label="The rule, in words" hint="Write what a broken prompt does, for example: “The prompt asks for a diagnosis about a named patient.”">
            <template #default="{ id, describedBy }">
              <textarea :id="id" v-model="form.ruleText" class="input" rows="4" maxlength="500" :aria-describedby="describedBy" />
            </template>
          </GwField>

          <div class="field">
            <span id="scope-label" class="label">Applies to</span>
            <div class="segmented" role="group" aria-labelledby="scope-label">
              <button type="button" :aria-pressed="scopeAll" @click="setScopeAll(true)">Every call</button>
              <button type="button" :aria-pressed="!scopeAll" @click="setScopeAll(false)">One namespace</button>
            </div>
            <template v-if="!scopeAll">
              <input v-model="form.scopeNamespace" class="input" list="rule-ns" autocomplete="off" aria-label="Namespace" placeholder="billing" />
              <datalist id="rule-ns"><option v-for="n in namespaces" :key="n" :value="n" /></datalist>
              <p class="hint">A namespace covers the ones under it: billing covers billing.invoices.</p>
            </template>
          </div>

          <div class="field">
            <span id="action-label" class="label">When it hits</span>
            <div class="segmented" role="group" aria-labelledby="action-label">
              <button type="button" :aria-pressed="form.action === 'flag'" @click="setAction('flag')">Flag the call</button>
              <button type="button" :aria-pressed="form.action === 'block'" @click="setAction('block')">Block the call</button>
            </div>
            <p v-if="form.kind === 'judged'" class="hint">Start with flag. A judge can be wrong, and text in a prompt can try to steer it. Read the flagged calls in Logs before you switch to block.</p>
            <p v-else class="hint">{{ form.action === 'block' ? 'The caller gets an error that names this rule.' : 'The call goes on, and its log row is marked flagged.' }}</p>
          </div>

          <label class="check">
            <input v-model="form.enabled" type="checkbox" />
            <span>Rule is on</span>
          </label>

          <p v-if="formError" class="form-error" role="alert">
            {{ typeof formError === 'string' ? formError : formError.message }} <span v-if="typeof formError !== 'string'" class="fix">{{ formError.fix }}</span>
          </p>

          <div v-if="editing" class="danger-zone">
            <template v-if="!confirmDelete">
              <p>Deleting removes the rule from the run order. Past hits stay in the logs.</p>
              <div><GwButton variant="danger" @click="onAskDelete">Delete rule</GwButton></div>
            </template>
            <template v-else>
              <p>Delete “{{ editing.name }}”? This cannot be undone.</p>
              <div class="confirm-row">
                <GwButton variant="danger" :busy="deleting" @click="onDelete">Delete</GwButton>
                <GwButton variant="ghost" @click="onKeep">Keep it</GwButton>
              </div>
            </template>
          </div>
        </form>
        <template #footer>
          <GwButton variant="ghost" @click="onClosePanel">Cancel</GwButton>
          <GwButton variant="primary" type="submit" form="rule-form" :busy="saving">{{ editing ? 'Save rule' : 'Add rule' }}</GwButton>
        </template>
      </GwPanel>

      <!-- Judge panel -->
      <GwPanel :open="judgeOpen" title="Judge settings" description="The model that reads prompts for judged rules." @close="onCloseJudge">
        <form id="judge-form" class="rule-form" novalidate @submit.prevent="onSaveJudge">
          <GwField label="Judge model" :hint="judgeHint">
            <template #default="{ id, describedBy }">
              <GwSelect :id="id" :model-value="jForm.model" :options="judgeOptions" :aria-describedby="describedBy" @update:model-value="setJudgeModel" />
            </template>
          </GwField>
          <GwField label="Second judge" hint="Asked only when the first judge is unsure.">
            <template #default="{ id, describedBy }">
              <GwSelect :id="id" :model-value="jForm.secondModel" :options="secondOptions" :aria-describedby="describedBy" @update:model-value="setSecondModel" />
            </template>
          </GwField>
          <div class="field">
            <span id="adapter-label" class="label">How the judge is asked</span>
            <div class="segmented" role="group" aria-labelledby="adapter-label">
              <button type="button" :aria-pressed="jForm.adapter === 'chat'" @click="setAdapter('chat')">Chat</button>
              <button type="button" :aria-pressed="jForm.adapter === 'jev'" @click="setAdapter('jev')">Jev</button>
            </div>
            <p class="hint">{{ jForm.adapter === 'chat' ? 'Puts the prompt between marker lines and tells the model to treat it as data.' : 'Needs an openrouter model. It has no marker lines around the prompt.' }}</p>
          </div>
          <div class="field">
            <span class="label">Unsure between</span>
            <div class="band">
              <input v-model="jForm.low" class="input num" inputmode="decimal" aria-label="Low end of the unsure band" />
              <span class="muted">and</span>
              <input v-model="jForm.high" class="input num" inputmode="decimal" aria-label="High end of the unsure band" />
            </div>
            <p class="hint">At or below the low number the rule is kept; at or above the high one it is broken. An unsure answer flags the call and never blocks it.</p>
          </div>
          <GwField label="Time limit" hint="In milliseconds, 200 to 30,000.">
            <template #default="{ id, describedBy }">
              <input :id="id" v-model="jForm.timeoutMs" class="input num limit" inputmode="numeric" :aria-describedby="describedBy" />
            </template>
          </GwField>
          <div class="field">
            <span id="failure-label" class="label">If the judge fails or runs out of time</span>
            <div class="segmented" role="group" aria-labelledby="failure-label">
              <button type="button" :aria-pressed="jForm.onFailure === 'flag'" @click="setFailure('flag')">Flag the call</button>
              <button type="button" :aria-pressed="jForm.onFailure === 'block'" @click="setFailure('block')">Block the call</button>
            </div>
          </div>
          <p class="hint">Each judge check is a call that costs money. It is logged under the namespace gateway.rules and counts toward caps.</p>
          <p v-if="jError" class="form-error" role="alert">
            {{ typeof jError === 'string' ? jError : jError.message }} <span v-if="typeof jError !== 'string'" class="fix">{{ jError.fix }}</span>
          </p>
        </form>
        <template #footer>
          <GwButton variant="ghost" @click="onCloseJudge">Cancel</GwButton>
          <GwButton variant="primary" type="submit" form="judge-form" :busy="jSaving">Save judge</GwButton>
        </template>
      </GwPanel>
    </div>
  </GwShell>
</template>

<style scoped>
.master { display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-bottom: var(--gap); padding-top: 16px; padding-bottom: 16px; }
.master h2 { font-size: var(--fs-section); line-height: 24px; font-weight: 600; }
.notice { margin-bottom: var(--gap); }

.rules-grid { display: grid; grid-template-columns: minmax(0, 7fr) minmax(0, 5fr); gap: var(--gap); align-items: start; }
.col { display: grid; gap: var(--gap); }

.rule-list { display: grid; }
.rule-row { display: flex; align-items: center; gap: 12px; min-height: 60px; padding: 8px 0; border-radius: 0; }
.rule-row + .rule-row { border-top: 1px solid var(--rule); }
.rule-row.off .rule-open, .rule-row.off .rank { color: var(--muted); }
.rule-row.over { background: var(--active); }
.rule-row.dragging { opacity: 0.5; }
.grip { width: 16px; height: 16px; flex: none; fill: none; stroke: var(--muted); stroke-width: 2.5; stroke-linecap: round; cursor: grab; }
.rank { width: 16px; flex: none; color: var(--muted); text-align: right; }
.rule-main { display: grid; flex: 1; min-width: 0; }
.rule-open { justify-self: start; max-width: 100%; padding: 0; border: 0; background: none; font-weight: 500; text-align: left; cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rule-open:hover { text-decoration: underline; text-underline-offset: 3px; }
.rule-sub { color: var(--muted); font-size: 13px; line-height: 19px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* a deny pattern is literal code, so it is set in the mono face. taste-skill-ignore */
.code { font-family: var(--font-mono); font-size: 12px; } /* taste-skill-ignore */
.move { display: flex; flex: none; }
.btn.icon { width: 32px; height: 32px; padding: 0; color: var(--muted); }
.btn.icon svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
.skeleton.line.wide { width: 60%; }

.judge-head { margin-bottom: 4px; }
.panel > header .meta { font-size: 13px; }
.judge-kv { padding: 0; }
.judge-kv dd { margin: 0; }
.block-error.inline { margin: 0; }

.test-form { display: grid; gap: 16px; }
.run-row { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.cost-note { color: var(--muted); font-size: 13px; line-height: 19px; flex: 1; min-width: 160px; }
.result { display: grid; gap: 8px; margin-top: 20px; padding-top: 16px; border-top: 1px solid var(--rule); }
.verdict { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.took { margin-left: auto; color: var(--muted); }
.small { font-size: 13px; line-height: 19px; }
.hits { display: grid; }
.hit { display: flex; align-items: center; gap: 12px; min-height: 48px; }
.hit + .hit { border-top: 1px solid var(--rule); }
.hit-main { display: grid; flex: 1; min-width: 0; }
.hit-name { font-weight: 500; }

.rule-form { display: grid; gap: 16px; }
.label { font-weight: 500; }
.field .hint, .rule-form > .hint { color: var(--muted); font-size: var(--fs-small); line-height: 18px; }
.limit { width: 160px; text-align: right; }
.band { display: flex; align-items: center; gap: 8px; }
.band .input { width: 96px; text-align: right; }
.flags { display: grid; gap: 2px; margin: 0; padding: 0; border: 0; }
.flags legend { margin-bottom: 6px; padding: 0; }
.chips { display: flex; flex-wrap: wrap; gap: 6px; }
.chip { display: inline-flex; align-items: center; gap: 4px; height: 28px; padding: 0 4px 0 10px; border-radius: var(--radius-chip); background: var(--raised); font-size: 13px; }
.chip-x { display: grid; place-items: center; width: 22px; height: 22px; padding: 0; border: 0; border-radius: 4px; background: none; color: var(--muted); cursor: pointer; }
.chip-x:hover { background: var(--active); color: var(--text); }
.chip-x svg { width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; }
.form-error { color: var(--negative); font-size: var(--fs-small); line-height: 18px; }
.form-error .fix { color: var(--text); }
.confirm-row { display: flex; gap: 8px; }

@media (max-width: 1100px) {
  .rules-grid { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 640px) {
  .panel > header { flex-wrap: wrap; row-gap: 4px; }
  .panel > header h2 { white-space: nowrap; }
  .grip { display: none; }
  .rule-row { flex-wrap: wrap; row-gap: 4px; }
  .rule-main { flex-basis: calc(100% - 28px); }
  .rule-row .pill { margin-left: 28px; }
  .rule-row .switch { margin-left: auto; }
}
</style>
