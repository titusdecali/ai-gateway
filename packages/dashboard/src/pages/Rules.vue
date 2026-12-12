<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { api, ApiError, type CatalogModel, type Namespace, type Page } from '../api'
import GwButton from '../components/GwButton.vue'
import GwEmpty from '../components/GwEmpty.vue'
import GwField from '../components/GwField.vue'
import GwPanel from '../components/GwPanel.vue'
import GwSelect, { type GwOption } from '../components/GwSelect.vue'
import GwShell from '../components/GwShell.vue'
import { count, duration, plural } from '../format'
import { t } from '../i18n'
import {
  defaultAction, emptyRuleForm, formFromRule, KIND_HELP, KIND_LABEL, missingFields, PATTERN_FLAGS, reorder, RULE_KINDS, ruleBody,
  scopeText, sendMove, settingsSummary,
  type JudgeAnswer, type JudgeSettings, type Rule, type RuleAction, type RuleForm, type RuleKind, type RuleTestResult,
} from '../rule-form'
import { toast } from '../toast'
import { onShow } from '../use-load'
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

const asError = (e: unknown, message: string) => (e instanceof ApiError ? e : new ApiError(0, 'unknown', message, t('Try again.')))

/** `quiet` is the background refresh: no loading state, and a failure keeps what is on screen. */
async function loadRules(quiet = false) {
  if (!quiet) {
    loading.value = true
    loadError.value = null
  }
  try {
    const [list, on] = await Promise.all([api<{ rules: Rule[] }>('/rules'), api<{ enabled: boolean }>('/rules/enabled')])
    rules.value = list.rules
    blockOn.value = on.enabled
    loadError.value = null
  } catch (e) {
    if (!quiet) loadError.value = asError(e, t('The rules did not load.'))
  } finally {
    loading.value = false
  }
}

async function loadJudge(quiet = false) {
  if (!quiet) judgeError.value = null
  try {
    judge.value = await api<JudgeAnswer>('/rules/judge')
    judgeError.value = null
  } catch (e) {
    if (!quiet) judgeError.value = asError(e, t('The AI check settings did not load.'))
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

// Coming back to the page refreshes quietly, but not while a rule is being dragged or moved, or while
// a side panel is open: the AI check form refills from the settings, so a refresh would wipe it.
function refresh() {
  if (dragId.value || moving.value || panelOpen.value || judgeOpen.value) return
  void loadRules(true)
  void loadJudge(true)
}
onShow(() => {
  void loadRules()
  void loadJudge()
  void loadPickers()
}, refresh)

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
  if (loading.value || blockOn.value === null) return t('The checks every call passes before it reaches a model.')
  if (rules.value.length === 0) return t('No rules yet. Calls go straight to their model.')
  const blocking = onRules.value.filter((r) => r.action === 'block').length
  const flagging = onRules.value.length - blocking
  const vars = { rules: plural(onRules.value.length, 'rule'), blocking: count(blocking), flagging: count(flagging) }
  // With checking off the banner says so and the switches are dimmed, so the count stays the same sentence.
  // The English verbs agree with the count, so each combination is its own sentence.
  return t(`{rules} on: {blocking} block${blocking === 1 ? 's' : ''} calls, {flagging} flag${flagging === 1 ? 's' : ''} them.`, vars)
})

const masterNote = computed(() => {
  if (blockOn.value === null) return t('Reading the switch…')
  if (blockOn.value) return t('Every call is checked against the rules that are on, in the order below.')
  return rules.value.length ? t('No call is checked. The rules below wait until you turn it on.') : t('No call is checked.')
})
const switching = ref(false)
const switchNote = ref('')
async function onBlockToggle() {
  const next = !blockOn.value
  switching.value = true
  try {
    await api('/rules/enabled', { method: 'PUT', body: { enabled: next } })
    blockOn.value = next
    switchNote.value = next ? t('Turned on. New calls are checked from now.') : t('Turned off. New calls are not checked.')
  } catch (e) {
    switchNote.value = e instanceof ApiError ? `${e.message} ${e.fix}` : t('The switch did not change.')
  } finally {
    switching.value = false
  }
}

// ---- rule list and reorder
const ruleName = (id: string) => (id === 'judge' ? t('The AI check') : rules.value.find((r) => r.id === id)?.name ?? t('A deleted rule'))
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
    if (position !== null) moveNote.value = t('{name} moved to position {position} of {total}.', { name: r.name, position, total: ids.length })
  } catch (e) {
    rules.value = before
    moveNote.value = e instanceof ApiError ? `${e.message} ${e.fix}` : t('The rule did not move.')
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
    toast(t(r.enabled ? '{name} is on' : '{name} is off', { name: r.name }))
  } catch (e) {
    toast(e instanceof ApiError ? e.message : t('The rule did not change.'), 'error')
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

const kindOptions = computed<GwOption[]>(() => RULE_KINDS.map((k) => ({ value: k, label: t(KIND_LABEL[k]) })))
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
  if (!scopeAll.value && form.scopeNamespace.trim() === '') gaps.push('the app')
  if (gaps.length) { formError.value = t('Add {items}.', { items: gaps.map((g) => t(g)).join(', ') }); return }
  saving.value = true
  try {
    const body = ruleBody(form)
    if (editing.value) await api(`/rules/${encodeURIComponent(editing.value.id)}`, { method: 'PATCH', body })
    else await api('/rules', { body })
    toast(t('Saved {name}', { name: body.name }))
    onClosePanel()
    await loadRules()
  } catch (e) {
    formError.value = e instanceof ApiError ? e : t('The rule was not saved.')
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
    toast(t('Deleted {name}', { name: r.name }))
    onClosePanel()
    await loadRules()
  } catch (e) {
    formError.value = e instanceof ApiError ? e : t('The rule was not deleted.')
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
  { value: NONE, label: t('None'), hint: t('rules checked by AI are skipped') },
  ...(judge.value?.models ?? []).map((m) => ({
    value: m.id, label: m.id,
    disabled: jForm.adapter === 'jev' && m.provider !== 'openrouter',
  })),
])
const secondOptions = computed<GwOption[]>(() => [
  { value: NONE, label: t('None'), hint: t('an unsure answer flags the call') },
  ...(judge.value?.models ?? []).map((m) => ({ value: m.id, label: m.id })),
])
const modelName = (id: string | null) => id ?? t('None')
const judgeHint = computed(() => {
  if (judge.value && judge.value.models.length === 0) return t('No model can run an AI check yet. Allow an active model from a provider other than Anthropic on the Models page.')
  if (judgeUnusable.value && jForm.model === judge.value?.settings.model) return t('The saved model, {model}, is not in this list. Pick one that is.', { model: jForm.model })
  return t('Only active models that speak the chat format are listed.')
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
  if (!(low >= 0 && high <= 1 && low < high)) { jError.value = t('The unsure band needs 0 ≤ low < high ≤ 1.'); return }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 200 || timeoutMs > 30000) { jError.value = t('The time limit is a whole number from 200 to 30,000 ms.'); return }
  const body: JudgeSettings = {
    adapter: jForm.adapter, model: jForm.model === NONE ? null : jForm.model, secondModel: jForm.secondModel === NONE ? null : jForm.secondModel,
    low, high, timeoutMs, onFailure: jForm.onFailure,
  }
  jSaving.value = true
  try {
    await api('/rules/judge', { method: 'PUT', body })
    if (judge.value) judge.value = { ...judge.value, settings: body }
    toast(body.model ? t('AI check set to {model}', { model: body.model }) : t('AI check settings saved'))
    onCloseJudge()
  } catch (e) {
    jError.value = e instanceof ApiError ? e : t('The AI check settings were not saved.')
  } finally {
    jSaving.value = false
  }
}

// ---- test box
const test = reactive({ prompt: '', namespace: '', model: '', purpose: '' })
const testing = ref(false)
const testResult = ref<RuleTestResult | null>(null)
const testError = ref<ApiError | string | null>(null)
// Bumped on every run and bound as the verdict's :key, so a second "Run test" press always remounts
// it and replays the reveal, even though testResult is otherwise patched in place.
const testRunSeq = ref(0)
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
  const missing = [test.prompt.trim() === '' && 'a prompt', !test.namespace && 'an app', !test.model && 'a model'].filter((m): m is string => !!m)
  if (missing.length) { testError.value = t('Add {items}.', { items: missing.map((m) => t(m)).join(', ') }); return }
  testing.value = true
  try {
    testedNs.value = test.namespace
    testResult.value = await api<RuleTestResult>('/rules/test', {
      body: {
        namespace: test.namespace, model: test.model, purpose: test.purpose.trim() || null, maxOutputTokens: null,
        messages: [{ role: 'user', content: test.prompt }],
      },
    })
    // A new key only once the new result is in, so the verdict's entrance plays with the new text.
    testRunSeq.value++
  } catch (e) {
    testResult.value = null
    testError.value = e instanceof ApiError ? e : t('The test did not run.')
  } finally {
    testing.value = false
  }
}

const hitKind = (k: RuleKind | 'judge') => (k === 'judge' ? t('AI check') : t(KIND_LABEL[k]))
function hitNote(h: RuleTestResult['hits'][number]): string {
  const parts: string[] = []
  if (h.p_yes !== undefined) parts.push(t('AI check said {n}% yes', { n: Math.round(h.p_yes * 100) }))
  if (h.note) parts.push(h.note.replace(/_/g, ' '))
  return parts.join(' · ')
}

/** The warning when judged rules have no judge model. The English verb and pronoun agree with the count. */
const judgeMissingText = computed(() => t(
  judgedRules.value.length === 1
    ? '{rules} is skipped: no AI check model is chosen. Calls it covers are flagged, not blocked.'
    : '{rules} are skipped: no AI check model is chosen. Calls they cover are flagged, not blocked.',
  { rules: plural(judgedRules.value.length, 'rule checked by AI', 'rules checked by AI') },
))
const checkedText = computed(() => t(
  testScopeAt.value.length === 1 ? 'Checked against {rules} that covers {ns}.' : 'Checked against {rules} that cover {ns}.',
  { rules: plural(testScopeAt.value.length, 'rule'), ns: testedNs.value },
))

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
          <div class="kicker">AI Gateway · {{ t('Set up') }}</div>
          <h1 class="page-title">{{ t('Rules') }}</h1>
          <p class="sub">{{ finding }}</p>
        </div>
        <GwButton :variant="blockOn === false ? 'outline' : 'primary'" @click="onNew">{{ t('New rule') }}</GwButton>
      </header>

      <div v-if="loadError" class="panel block-error" role="alert">
        <p><span class="err-dot" aria-hidden="true" />{{ loadError.message }} <span class="muted">{{ loadError.fix }}</span></p>
        <button type="button" class="card-link" @click="onRetry">{{ t('Retry') }}</button>
      </div>

      <section v-else class="master" :class="blockOn === false ? 'callout' : 'panel'" aria-labelledby="master-title">
        <div class="master-text">
          <h2 id="master-title">
            <span v-if="blockOn === null" class="skeleton line" />
            <template v-else>{{ t(blockOn ? 'Checking calls is on' : 'Checking calls is off') }}</template>
          </h2>
          <p class="muted" aria-live="polite">
            {{ switchNote || masterNote }}
          </p>
        </div>
        <GwButton v-if="blockOn === false" variant="primary" :busy="switching" @click="onBlockToggle">{{ t('Turn on checking') }}</GwButton>
        <input
          v-else
          type="checkbox" role="switch" class="switch" :checked="blockOn === true" :disabled="blockOn === null || switching"
          aria-labelledby="master-title" @change="onBlockToggle"
        />
      </section>

      <div v-if="judgeMissing" class="callout notice" role="status">
        <p>{{ judgeMissingText }}</p>
        <button type="button" class="card-link" @click="onOpenJudge">{{ t('Choose an AI check model') }}</button>
      </div>

      <div v-else-if="judgeUnusable && judgedRules.length" class="callout notice" role="status">
        <p>{{ t('The AI check model {model} cannot run checks. It is not allowed, or its provider does not speak the chat format. Rules checked by AI fail and follow "if the check fails".', { model: judge?.settings.model ?? '' }) }}</p>
        <button type="button" class="card-link" @click="onOpenJudge">{{ t('Choose another') }}</button>
      </div>

      <div class="rules-grid">
        <div class="col">
          <section class="panel" aria-labelledby="list-title">
            <header>
              <h2 id="list-title">{{ t('Run order') }}</h2>
              <span class="meta">{{ t('The first rule that blocks stops the call.') }}</span>
            </header>
            <ol v-if="loading" class="rule-list" aria-busy="true">
              <li v-for="i in 4" :key="i" class="rule-row"><span class="skeleton line wide" /></li>
            </ol>
            <p v-else-if="loadError" class="muted">{{ t('The rule list did not load. Use Retry above.') }}</p>
            <GwEmpty v-else-if="rules.length === 0" :text="t('No rules yet. Add one to check calls before they reach a model.')">
              <GwButton variant="outline" @click="onNew">{{ t('New rule') }}</GwButton>
            </GwEmpty>
            <ol v-else class="rule-list" :class="{ waiting: blockOn === false }">
              <li
                v-for="(r, i) in rules" :key="r.id" class="rule-row" :class="{ off: !r.enabled, over: overId === r.id && dragId !== r.id, dragging: dragId === r.id }"
                draggable="true" @dragstart="onDragStart($event, r)" @dragover="onDragOver($event, r)" @drop="onDrop($event, r)" @dragend="onDragEnd"
              >
                <svg class="grip" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 4h.01M10 4h.01M6 8h.01M10 8h.01M6 12h.01M10 12h.01" /></svg>
                <span class="rank num" aria-hidden="true">{{ String(i + 1).padStart(2, '0') }}</span>
                <div class="rule-main">
                  <button type="button" class="rule-open" @click="onOpen(r)">{{ r.name }}</button>
                  <span class="rule-sub">{{ t(KIND_LABEL[r.kind]) }} · {{ scopeText(r.scopeNamespace) }}<template v-if="settingsSummary(r)"> · <span :class="{ code: r.kind === 'deny_pattern' }">{{ settingsSummary(r) }}</span></template></span>
                </div>
                <span class="pill" :class="{ neg: r.action === 'block' }">{{ r.action === 'block' ? t('Block') : t('Flag') }}</span>
                <input
                  type="checkbox" role="switch" class="switch" :checked="r.enabled" :disabled="toggling === r.id"
                  :aria-label="t(r.enabled ? '{name} is on' : '{name} is off', { name: r.name })" @change="onToggle(r)"
                />
                <span class="move">
                  <button type="button" class="btn ghost icon" :disabled="i === 0 || moving" :aria-label="t('Move {name} up', { name: r.name })" @click="onUp(r)">
                    <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 10l4-4 4 4" /></svg>
                  </button>
                  <button type="button" class="btn ghost icon" :disabled="i === rules.length - 1 || moving" :aria-label="t('Move {name} down', { name: r.name })" @click="onDown(r)">
                    <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4" /></svg>
                  </button>
                </span>
              </li>
            </ol>
            <p class="visually-hidden" aria-live="polite">{{ moveNote }}</p>
          </section>

          <details class="panel judge-box">
            <summary id="judge-title">{{ t('AI check settings (defaults work for most)') }}</summary>
            <div class="judge-head">
              <GwButton variant="outline" :disabled="!judge" @click="onOpenJudge">{{ t('Edit') }}</GwButton>
            </div>
            <div v-if="judgeError" class="block-error inline" role="alert">
              <p><span class="err-dot" aria-hidden="true" />{{ judgeError.message }}</p>
              <button type="button" class="card-link" @click="onRetry">{{ t('Retry') }}</button>
            </div>
            <dl v-else class="kv judge-kv">
              <div class="kv-row"><dt class="k">{{ t('AI check model') }}</dt><dd class="v" :class="{ muted: !judge?.settings.model }"><span v-if="!judge" class="skeleton line" /><template v-else>{{ modelName(judge.settings.model) }}</template></dd></div>
              <div class="kv-row"><dt class="k">{{ t('Second AI check model') }}</dt><dd class="v" :class="{ muted: !judge?.settings.secondModel }"><span v-if="!judge" class="skeleton line" /><template v-else>{{ modelName(judge.settings.secondModel) }}</template></dd></div>
              <div class="kv-row"><dt class="k">{{ t('Unsure between') }}</dt><dd class="v num"><span v-if="!judge" class="skeleton line" /><template v-else>{{ t('{low} and {high}, on a 0 to 1 scale', { low: judge.settings.low, high: judge.settings.high }) }}</template></dd></div>
              <div class="kv-row"><dt class="k">{{ t('Time limit') }}</dt><dd class="v num"><span v-if="!judge" class="skeleton line" /><template v-else>{{ duration(judge.settings.timeoutMs) }}</template></dd></div>
              <div class="kv-row"><dt class="k">{{ t('If the check fails') }}</dt><dd class="v"><span v-if="!judge" class="skeleton line" /><template v-else>{{ t(FAILURE_TEXT[judge.settings.onFailure]) }}</template></dd></div>
            </dl>
          </details>
        </div>

        <section class="panel test" aria-labelledby="test-title">
          <header>
            <h2 id="test-title">{{ t('Test a prompt') }}</h2>
          </header>
          <form class="test-form" novalidate @submit.prevent="onRunTest">
            <GwField :label="t('Prompt')" :hint="t('Checked as one user message. No model is called.')">
              <template #default="{ id, describedBy }">
                <textarea :id="id" v-model="test.prompt" class="input" rows="5" :aria-describedby="describedBy" />
              </template>
            </GwField>
            <div class="field-pair">
              <GwField :label="t('App')">
                <template #default="{ id }">
                  <GwSelect :id="id" :model-value="test.namespace || null" :options="nsOptions" :placeholder="pickersLoading ? t('Loading…') : t('No apps')" @update:model-value="setTestNs" />
                </template>
              </GwField>
              <GwField :label="t('Model')">
                <template #default="{ id }">
                  <GwSelect :id="id" :model-value="test.model || null" :options="testModelOptions" :placeholder="pickersLoading ? t('Loading…') : t('No active models')" @update:model-value="setTestModel" />
                </template>
              </GwField>
            </div>
            <GwField :label="t('Purpose')" :hint='t("Optional. Only a \"Require a purpose\" rule reads it.")'>
              <template #default="{ id, describedBy }">
                <input :id="id" v-model="test.purpose" class="input" autocomplete="off" :aria-describedby="describedBy" />
              </template>
            </GwField>
            <div class="run-row">
              <GwButton type="submit" variant="outline" :busy="testing">{{ t('Run test') }}</GwButton>
              <p class="cost-note">{{ hasJudged ? t('Rules checked by AI call a model, so a run may cost a little.') : t('Without rules checked by AI, a run costs nothing.') }}</p>
            </div>
          </form>

          <div class="result" aria-live="polite">
            <p v-if="testError" class="form-error" role="alert">
              {{ typeof testError === 'string' ? testError : testError.message }} <span v-if="typeof testError !== 'string'" class="fix">{{ testError.fix }}</span>
            </p>
            <template v-else-if="testResult">
              <p class="verdict" :key="testRunSeq">
                <span class="pill" :class="testResult.blockedBy ? 'neg' : 'pos'">{{ testResult.blockedBy ? t('Would block') : t('Would pass') }}</span>
                <span v-if="testResult.blockedBy">{{ t('by {rule}', { rule: ruleName(testResult.blockedBy) }) }}</span>
                <span class="took num">{{ duration(testResult.ms) }}</span>
              </p>
              <p class="muted small">
                {{ checkedText }}
                <template v-if="!blockOn">{{ t('Checking calls is off, so real calls are not checked yet.') }}</template>
              </p>
              <ul v-if="testResult.hits.length" class="hits">
                <li v-for="(h, i) in testResult.hits" :key="i" class="hit">
                  <span class="hit-main">
                    <span class="hit-name">{{ ruleName(h.rule_id) }}</span>
                    <span class="rule-sub">{{ hitKind(h.kind) }}<template v-if="hitNote(h)"> · {{ hitNote(h) }}</template></span>
                  </span>
                  <span class="pill" :class="{ neg: h.action === 'block' }">{{ h.action === 'block' ? t('Block') : t('Flag') }}</span>
                </li>
              </ul>
              <p v-else class="muted small">{{ t('No rule hit this prompt.') }}</p>
            </template>
            <p v-else class="muted small">{{ t('Results show which rules hit, which one would block, and how long the check took.') }}</p>
          </div>
        </section>
      </div>

      <!-- Rule panel -->
      <GwPanel :open="panelOpen" :title="editing ? t('Edit rule') : t('New rule')" @close="onClosePanel">
        <form id="rule-form" class="rule-form" novalidate @submit.prevent="onSave">
          <GwField :label="t('Name')">
            <template #default="{ id }">
              <input :id="id" v-model="form.name" class="input" maxlength="100" autocomplete="off" />
            </template>
          </GwField>
          <GwField :label="t('Kind')" :hint="t(KIND_HELP[form.kind])">
            <template #default="{ id, describedBy }">
              <GwSelect :id="id" :model-value="form.kind" :options="kindOptions" :aria-describedby="describedBy" @update:model-value="setKind" />
            </template>
          </GwField>

          <!-- one form per kind -->
          <div v-if="form.kind === 'allow_models' || form.kind === 'deny_models'" class="field">
            <span id="models-label" class="label">{{ t('Models') }}</span>
            <ul v-if="form.models.length" class="chips" aria-labelledby="models-label">
              <li v-for="m in form.models" :key="m" class="chip">
                <span>{{ m }}</span>
                <button type="button" class="chip-x" :aria-label="t('Remove {name}', { name: m })" @click="removeModel(m)">
                  <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 5l6 6M11 5l-6 6" /></svg>
                </button>
              </li>
            </ul>
            <GwSelect :model-value="null" :options="modelOptions" :placeholder="t('Add a model')" aria-labelledby="models-label" @update:model-value="addModel" />
          </div>
          <GwField v-else-if="form.kind === 'max_input_tokens' || form.kind === 'max_output_tokens'" :label="t('Token limit')" :hint="t('A whole number. Calls over it hit the rule.')">
            <template #default="{ id, describedBy }">
              <input :id="id" v-model="form.limit" class="input num limit" inputmode="numeric" autocomplete="off" :aria-describedby="describedBy" />
            </template>
          </GwField>
          <template v-else-if="form.kind === 'deny_pattern'">
            <GwField :label="t('Pattern')" :hint="t('A JavaScript regular expression, without the slashes.')">
              <template #default="{ id, describedBy }">
                <input :id="id" v-model="form.pattern" class="input mono" spellcheck="false" autocomplete="off" :aria-describedby="describedBy" />
              </template>
            </GwField>
            <fieldset class="flags">
              <legend class="label">{{ t('Options') }}</legend>
              <label v-for="f in PATTERN_FLAGS" :key="f.flag" class="check">
                <input type="checkbox" :checked="form.flags.includes(f.flag)" @change="toggleFlag(f.flag)" />
                <span>{{ t(f.label) }}</span>
              </label>
            </fieldset>
          </template>
          <GwField v-else-if="form.kind === 'judged'" :label="t('The rule, in words')" :hint='t("Write what a broken prompt does, for example: \"The prompt asks for a diagnosis about a named patient.\"")'>
            <template #default="{ id, describedBy }">
              <textarea :id="id" v-model="form.ruleText" class="input" rows="4" maxlength="500" :aria-describedby="describedBy" />
            </template>
          </GwField>

          <div class="field">
            <span id="scope-label" class="label">{{ t('Applies to') }}</span>
            <div class="segmented" role="group" aria-labelledby="scope-label">
              <button type="button" :aria-pressed="scopeAll" @click="setScopeAll(true)">{{ t('Every call') }}</button>
              <button type="button" :aria-pressed="!scopeAll" @click="setScopeAll(false)">{{ t('One app') }}</button>
            </div>
            <template v-if="!scopeAll">
              <input v-model="form.scopeNamespace" class="input" list="rule-ns" autocomplete="off" :aria-label="t('App')" placeholder="billing" />
              <datalist id="rule-ns"><option v-for="n in namespaces" :key="n" :value="n" /></datalist>
              <p class="hint">{{ t('An app covers the ones under it: billing covers billing.invoices.') }}</p>
            </template>
          </div>

          <div class="field">
            <span id="action-label" class="label">{{ t('When it hits') }}</span>
            <div class="segmented" role="group" aria-labelledby="action-label">
              <button type="button" :aria-pressed="form.action === 'flag'" @click="setAction('flag')">{{ t('Flag the call') }}</button>
              <button type="button" :aria-pressed="form.action === 'block'" @click="setAction('block')">{{ t('Block the call') }}</button>
            </div>
            <p v-if="form.kind === 'judged'" class="hint">{{ t('Start with flag. An AI check can be wrong, and text in a prompt can try to steer it. Read the flagged calls on the Calls page before you switch to block.') }}</p>
            <p v-else class="hint">{{ form.action === 'block' ? t('The caller gets an error that names this rule.') : t('The call goes on, and its log row is marked flagged.') }}</p>
          </div>

          <label class="check">
            <input v-model="form.enabled" type="checkbox" />
            <span>{{ t('Rule is on') }}</span>
          </label>

          <p v-if="formError" class="form-error" role="alert">
            {{ typeof formError === 'string' ? formError : formError.message }} <span v-if="typeof formError !== 'string'" class="fix">{{ formError.fix }}</span>
          </p>

          <div v-if="editing" class="danger-zone">
            <template v-if="!confirmDelete">
              <p>{{ t('Deleting removes the rule from the run order. Past hits stay in the logs.') }}</p>
              <div><GwButton variant="danger" @click="onAskDelete">{{ t('Delete rule') }}</GwButton></div>
            </template>
            <template v-else>
              <p>{{ t('Delete "{name}"? This cannot be undone.', { name: editing.name }) }}</p>
              <div class="confirm-row">
                <GwButton variant="danger" :busy="deleting" @click="onDelete">{{ t('Delete') }}</GwButton>
                <GwButton variant="ghost" @click="onKeep">{{ t('Keep it') }}</GwButton>
              </div>
            </template>
          </div>
        </form>
        <template #footer>
          <GwButton variant="ghost" @click="onClosePanel">{{ t('Cancel') }}</GwButton>
          <GwButton variant="primary" type="submit" form="rule-form" :busy="saving">{{ editing ? t('Save rule') : t('Add rule') }}</GwButton>
        </template>
      </GwPanel>

      <!-- Judge panel -->
      <GwPanel :open="judgeOpen" :title="t('AI check settings')" :description="t('The model that reads prompts for rules checked by AI.')" @close="onCloseJudge">
        <form id="judge-form" class="rule-form" novalidate @submit.prevent="onSaveJudge">
          <GwField :label="t('AI check model')" :hint="judgeHint">
            <template #default="{ id, describedBy }">
              <GwSelect :id="id" :model-value="jForm.model" :options="judgeOptions" :aria-describedby="describedBy" @update:model-value="setJudgeModel" />
            </template>
          </GwField>
          <GwField :label="t('Second AI check model')" :hint="t('Asked only when the first check is unsure.')">
            <template #default="{ id, describedBy }">
              <GwSelect :id="id" :model-value="jForm.secondModel" :options="secondOptions" :aria-describedby="describedBy" @update:model-value="setSecondModel" />
            </template>
          </GwField>
          <div class="field">
            <span id="adapter-label" class="label">{{ t('How the check is asked') }}</span>
            <div class="segmented" role="group" aria-labelledby="adapter-label">
              <button type="button" :aria-pressed="jForm.adapter === 'chat'" @click="setAdapter('chat')">Chat</button>
              <button type="button" :aria-pressed="jForm.adapter === 'jev'" @click="setAdapter('jev')">Jev</button>
            </div>
            <p class="hint">{{ jForm.adapter === 'chat' ? t('Puts the prompt between marker lines and tells the model to treat it as data.') : t('Jev, OpenRouter\'s evaluation format. Needs an OpenRouter model. It has no marker lines around the prompt.') }}</p>
          </div>
          <div class="field">
            <span class="label">{{ t('Unsure between') }}</span>
            <div class="band">
              <input v-model="jForm.low" class="input num" inputmode="decimal" :aria-label="t('Low end of the unsure band')" />
              <span class="muted">{{ t('and') }}</span>
              <input v-model="jForm.high" class="input num" inputmode="decimal" :aria-label="t('High end of the unsure band')" />
            </div>
            <p class="hint">{{ t('At or below the low number the rule is kept; at or above the high one it is broken. An unsure answer flags the call and never blocks it.') }}</p>
          </div>
          <GwField :label="t('Time limit')" :hint="t('In milliseconds, 200 to 30,000.')">
            <template #default="{ id, describedBy }">
              <input :id="id" v-model="jForm.timeoutMs" class="input num limit" inputmode="numeric" :aria-describedby="describedBy" />
            </template>
          </GwField>
          <div class="field">
            <span id="failure-label" class="label">{{ t('If the check fails or runs out of time') }}</span>
            <div class="segmented" role="group" aria-labelledby="failure-label">
              <button type="button" :aria-pressed="jForm.onFailure === 'flag'" @click="setFailure('flag')">{{ t('Flag the call') }}</button>
              <button type="button" :aria-pressed="jForm.onFailure === 'block'" @click="setFailure('block')">{{ t('Block the call') }}</button>
            </div>
          </div>
          <p class="hint">{{ t('Each AI check is a call that costs money. It is logged under the app gateway.rules and counts toward spending limits.') }}</p>
          <p v-if="jError" class="form-error" role="alert">
            {{ typeof jError === 'string' ? jError : jError.message }} <span v-if="typeof jError !== 'string'" class="fix">{{ jError.fix }}</span>
          </p>
        </form>
        <template #footer>
          <GwButton variant="ghost" @click="onCloseJudge">{{ t('Cancel') }}</GwButton>
          <GwButton variant="primary" type="submit" form="judge-form" :busy="jSaving">{{ t('Save AI check') }}</GwButton>
        </template>
      </GwPanel>
    </div>
  </GwShell>
</template>

<style scoped>
.master { display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-bottom: var(--gap); padding-top: 16px; padding-bottom: 16px; }
.master h2 { font-size: var(--fs-section); line-height: 24px; font-weight: 600; }
/* off means no call is checked right now: a warning edge, and the button to turn it on */
.master.callout { flex-wrap: nowrap; padding: 16px; }
.notice { justify-content: space-between; margin-bottom: var(--gap); }

.rules-grid { display: grid; grid-template-columns: minmax(0, 7fr) minmax(0, 5fr); gap: var(--gap); align-items: start; }
.col { display: grid; gap: var(--gap); }

.rule-list { display: grid; }
.rule-row { display: flex; align-items: center; gap: 12px; min-height: 60px; padding: 8px 0; border-radius: 0; }
.rule-row + .rule-row { border-top: 1px solid var(--rule); }
.rule-row.off .rule-open, .rule-row.off .rank { color: var(--muted); }
.rule-row.over { background: var(--active); }
.rule-row.dragging { opacity: 0.5; }
/* checking is off: a rule's switch can still be set, but it does nothing yet. The banner above
   the list already says so in words ("The rules below wait until you turn it on") — never dim a
   control with opacity (DIRECTION §13); each switch keeps its real on/off colour. */
.grip { width: 16px; height: 16px; flex: none; fill: none; stroke: var(--muted); stroke-width: 2.5; stroke-linecap: round; cursor: grab; }
.rank { width: 20px; flex: none; color: var(--faint); font-family: var(--font-mono); font-size: 12px; text-align: right; }
.rule-main { display: grid; flex: 1; min-width: 0; }
.rule-open { justify-self: start; max-width: 100%; padding: 0; border: 0; background: none; font-weight: 500; text-align: left; cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rule-open:hover { text-decoration: underline; text-underline-offset: 3px; }
.rule-sub { color: var(--muted); font-size: 13px; line-height: 19px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* a deny pattern is literal code, so it is set in the mono face. */
.code { font-family: var(--font-mono); font-size: 12px; } /* */
.move { display: flex; flex: none; }
/* with a mouse, the arrows show on the row being pointed at or focused; a touch screen always shows them */
@media (hover: hover) and (pointer: fine) {
  .move { opacity: 0; transition: opacity var(--t-hover) ease; }
  .rule-row:hover .move, .rule-row:focus-within .move { opacity: 1; }
}
.btn.icon { width: 32px; height: 32px; padding: 0; color: var(--muted); }
.btn.icon svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
.skeleton.line.wide { width: 60%; }

.judge-box summary { cursor: pointer; font-size: var(--fs-body); font-weight: 500; color: var(--muted); }
.judge-box[open] summary { margin-bottom: 8px; }
.judge-head { display: flex; justify-content: flex-end; margin-bottom: 4px; }
.panel > header .meta { font-size: 13px; }
.judge-kv { padding: 0; }
.judge-kv dd { margin: 0; }
.block-error.inline { margin: 0; }

.test-form { display: grid; gap: 16px; }
.run-row { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.cost-note { color: var(--muted); font-size: 13px; line-height: 19px; flex: 1; min-width: 160px; }
.result { display: grid; gap: 8px; margin-top: 20px; padding-top: 16px; border-top: 1px solid var(--rule); }
.verdict {
  display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
  transition: opacity 160ms var(--ease-out), transform 160ms var(--ease-out);
}
@starting-style {
  .verdict { opacity: 0; transform: translateY(4px); }
}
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
  .judge-kv > * { padding: 8px 0; }
  .panel > header { flex-wrap: wrap; row-gap: 4px; }
  .panel > header h2 { white-space: nowrap; }
  .grip { display: none; }
  .rule-row { flex-wrap: wrap; row-gap: 4px; }
  .rule-main { flex-basis: calc(100% - 32px); }
  .rule-row .pill { margin-left: 32px; }
  .rule-row .switch { margin-left: auto; }
  .btn.icon { width: 44px; height: 44px; }
}
</style>
