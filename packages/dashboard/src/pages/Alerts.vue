<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { api, ApiError } from '../api'
import {
  alertSentence, breachText, eventLogsQuery, eventScopeText, limitText,
  type AlertEvent, type AlertKind, type AlertRule, type Metric, type ScopeType, type TimeWindow, type UnusualSettings,
} from '../alert-text'
import GwButton from '../components/GwButton.vue'
import GwField from '../components/GwField.vue'
import GwPanel from '../components/GwPanel.vue'
import GwSelect, { type GwOption } from '../components/GwSelect.vue'
import GwShell from '../components/GwShell.vue'
import GwTable, { type GwColumn } from '../components/GwTable.vue'
import { count, DASH, money, plural, shortTime } from '../format'
import { t } from '../i18n'
import { actorName, loadPeople, type Person } from '../reports'
import { session } from '../session'
import { toast } from '../toast'
import './config-pages.css'

// Alerts. The screen's question: "What will email us, and what did?"
// Three tabs, kept in the URL (?tab=): the alert rules and caps in one table, the unusual-usage
// check, and the history of alert events with whether each email went out. The open rule is in the
// URL too (?rule=<id> or ?rule=new), so a link opens the same panel.
//
// The rule panel writes the rule as one sentence while it is filled in (alert-text.ts). A cap's
// sentence says that calls are blocked when it is reached.

type Tab = 'rules' | 'unusual' | 'history'
const TABS: { id: Tab; label: string }[] = [
  { id: 'rules', label: 'Alerts and limits' },
  { id: 'unusual', label: 'Unusual usage' },
  { id: 'history', label: 'History' },
]
// One page of history. The gateway allows up to 200.
const HISTORY_PAGE = 50
// The gateway's own limit on addresses per rule (MAX_RECIPIENTS in src/alerts/rules.ts).
const MAX_RECIPIENTS = 20

const route = useRoute()
const router = useRouter()
// A viewer or an engineer may read this page; only an admin may change anything on it.
const isAdmin = computed(() => session.state?.user?.role === 'admin')
// Unusual usage is settings only, and only an admin may read them, so others do not get the tab.
const tabs = computed(() => (isAdmin.value ? TABS : TABS.filter((x) => x.id !== 'unusual')))
const tab = computed<Tab>(() => (tabs.value.some((x) => x.id === route.query.tab) ? (route.query.tab as Tab) : 'rules'))

// ---- data
const rules = ref<AlertRule[]>([])
const rulesLoading = ref(true)
const rulesError = ref<ApiError | null>(null)

const events = ref<AlertEvent[]>([])
const eventsCursor = ref<string | null>(null)
const eventsLoading = ref(true)
const eventsMore = ref(false)
const eventsError = ref<ApiError | null>(null)

const unusual = ref<UnusualSettings | null>(null)
const unusualError = ref<ApiError | null>(null)

const suggestions = ref<Record<string, string[]>>({})

// People by id, so a caller or owner reads as a name everywhere a rule names one: the datalist, the
// live sentence, the rules table and the history. Reused from Overview and Logs (reports.ts).
const people = ref<Map<string, Person>>(new Map())
/** A caller or owner id shown as the person's name; the other scope types already show a name. */
function scopeName(type: Exclude<ScopeType, 'all'>, value: string): string {
  return type === 'actor' || type === 'owner' ? (actorName(value, people.value) ?? value) : value
}

// `message` is the whole English sentence, so Korean has one key for each.
const asError = (e: unknown, message: string) => (e instanceof ApiError ? e : new ApiError(0, 'unknown', t(message), t('Try again.')))

async function loadRules() {
  rulesLoading.value = true
  rulesError.value = null
  try {
    rules.value = (await api<{ rules: AlertRule[] }>('/alert-rules')).rules
  } catch (e) {
    rulesError.value = asError(e, 'The alerts did not load.')
  } finally {
    rulesLoading.value = false
  }
}

async function loadEvents(more = false) {
  if (more) eventsMore.value = true
  else eventsLoading.value = true
  eventsError.value = null
  try {
    const page = await api<{ events: AlertEvent[]; nextCursor: string | null }>('/alert-events', {
      query: { limit: HISTORY_PAGE, cursor: more ? eventsCursor.value : null },
    })
    events.value = more ? [...events.value, ...page.events] : page.events
    eventsCursor.value = page.nextCursor
  } catch (e) {
    eventsError.value = asError(e, 'The alert history did not load.')
  } finally {
    eventsLoading.value = false
    eventsMore.value = false
  }
}

async function loadUnusual() {
  // Reading this needs admin (the gateway's /unusual is admin only), so a viewer or an engineer
  // never calls it and never sees a load error for a page they cannot see anyway.
  if (!isAdmin.value) return
  unusualError.value = null
  try {
    unusual.value = await api<UnusualSettings>('/unusual')
    resetUnusualForm()
  } catch (e) {
    unusualError.value = asError(e, 'The unusual-usage settings did not load.')
  }
}

async function loadSuggestions() {
  // Names seen in recent calls, offered while typing a scope. A failure only loses the suggestions.
  try {
    const f = await api<{ namespaces: string[]; actors: string[]; owners: string[]; providers: string[]; models: string[] }>('/filters')
    suggestions.value = { namespace: f.namespaces, actor: f.actors, owner: f.owners, provider: f.providers, model: f.models }
  } catch { /* the field still takes any name */ }
}

// Whether alert emails can go out. null until known, so nothing flashes while it loads.
const emailWorks = ref<boolean | null>(null)
async function loadEmail() {
  try {
    emailWorks.value = (await api<{ email: { works: boolean } }>('/settings')).email.works
  } catch {
    emailWorks.value = null
  }
}

onMounted(() => {
  void loadEmail()
  void loadRules()
  void loadEvents()
  void loadUnusual()
  void loadSuggestions()
  void loadPeople().then((p) => { people.value = p })
})

// ---- title row
const ruleById = computed(() => new Map(rules.value.map((r) => [r.id, r])))
const onCount = computed(() => rules.value.filter((r) => r.enabled))
const finding = computed(() => {
  if (rulesLoading.value) return t('Alerts, spending limits, and the emails they sent.')
  if (rulesError.value) return t('The alerts did not load.')
  const alerts = onCount.value.filter((r) => r.kind === 'alert').length
  const caps = onCount.value.length - alerts
  const on = rules.value.length === 0
    ? t('No alerts or spending limits yet')
    : t('{alerts} and {caps} on', { alerts: plural(alerts, 'alert'), caps: plural(caps, 'spending limit') })
  const last = events.value[0]
  if (!last) return t('{on}. Nothing has fired yet.', { on })
  if (!last.emailed) return t('{on}. The last alert, {time}, was not emailed, because {reason}.', { on, time: shortTime(last.time), reason: last.emailError ?? t('no reason recorded') })
  return t('{on}. The last alert email went out {time}.', { on, time: shortTime(last.time) })
})

function onTab(id: Tab) {
  void router.replace({ query: { ...route.query, tab: id === 'rules' ? undefined : id } })
}

function onTabKey(e: KeyboardEvent) {
  const i = tabs.value.findIndex((x) => x.id === tab.value)
  const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
  if (!step) return
  e.preventDefault()
  const next = tabs.value[(i + step + tabs.value.length) % tabs.value.length]!
  onTab(next.id)
  document.getElementById(`tab-${next.id}`)?.focus()
}

// ---- rules table
const columns = computed<GwColumn<AlertRule>[]>(() => [
  { key: 'name', label: t('Name'), phone: 'main', width: '52%' },
  { key: 'kind', label: t('Kind'), format: (r) => (r.kind === 'cap' ? t('Spending limit') : t('Alert')) },
  { key: 'threshold', label: t('Limit'), numeric: true, format: (r) => limitText(r.metric, r.threshold, r.window) },
  { key: 'enabled', label: t('Status'), format: (r) => (r.enabled ? t('On') : t('Off')) },
])
// A non-admin gets no "add one" invitation, since they cannot add one.
const rulesEmptyText = computed(() => (isAdmin.value
  ? t('No alerts or spending limits yet. Add one to get an email when spend or calls pass an amount.')
  : t('No alerts or spending limits yet.')))

/** The phone's second line: the limit first, then kind and status, with no labels. */
function ruleSub(r: AlertRule): string[] {
  return [limitText(r.metric, r.threshold, r.window), r.kind === 'cap' ? t('Spending limit') : t('Alert'), r.enabled ? t('On') : t('Off')]
}

/** "billing is on": one sentence for each state, for the toast and the switch label. */
function ruleStateText(name: string, on: boolean): string {
  return on ? t('{name} is on', { name }) : t('{name} is off', { name })
}

const toggling = ref<string | null>(null)
async function onToggle(r: AlertRule) {
  toggling.value = r.id
  const next = !r.enabled
  try {
    await api(`/alert-rules/${encodeURIComponent(r.id)}`, { method: 'PATCH', body: { enabled: next } })
    r.enabled = next
    toast(ruleStateText(r.name, next))
  } catch (e) {
    toast(e instanceof ApiError ? e.message : t('The rule did not change.'), 'error')
  } finally {
    toggling.value = null
  }
}

// ---- the rule panel
interface AlertForm {
  name: string; kind: AlertKind; scopeType: ScopeType; each: boolean; scopeValue: string
  metric: Metric; window: TimeWindow; threshold: string; recipients: string; notifyOwner: boolean; enabled: boolean
}
const blankForm = (): AlertForm => ({
  name: '', kind: 'alert', scopeType: 'actor', each: true, scopeValue: '', metric: 'spend', window: 'day',
  threshold: '', recipients: '', notifyOwner: false, enabled: true,
})
const form = reactive<AlertForm>(blankForm())
const formError = ref<ApiError | string | null>(null)
const saving = ref(false)
const confirmDelete = ref(false)
const deleting = ref(false)

const openId = computed(() => (typeof route.query.rule === 'string' ? route.query.rule : null))
const editing = computed(() => (openId.value && openId.value !== 'new' ? ruleById.value.get(openId.value) ?? null : null))
// Non-admins never get the edit panel, even from an old link with ?rule= in it.
const panelOpen = computed(() => isAdmin.value && (openId.value === 'new' || editing.value !== null))

function fillForm() {
  Object.assign(form, blankForm())
  formError.value = null
  confirmDelete.value = false
  const r = editing.value
  if (!r) return
  Object.assign(form, {
    name: r.name, kind: r.kind, scopeType: r.scopeType, each: r.scopeValue === '*', scopeValue: r.scopeValue === '*' ? '' : (r.scopeValue ?? ''),
    metric: r.metric, window: r.window, threshold: String(r.threshold), recipients: r.recipients.join(', '), notifyOwner: r.notifyOwner, enabled: r.enabled,
  })
}
// Refill only when another rule opens, so a late list load never wipes what is being typed.
watch([openId, () => editing.value?.id], fillForm, { immediate: true })

function openPanel(id: string) {
  void router.replace({ query: { ...route.query, tab: undefined, rule: id } })
}
function onNew() { openPanel('new') }
function onSelect(r: AlertRule) { openPanel(r.id) }
function onClosePanel() {
  void router.replace({ query: { ...route.query, rule: undefined } })
}

const scopeOptions = computed<GwOption[]>(() => [
  { value: 'all', label: t('The whole gateway') },
  { value: 'namespace', label: t('App') },
  { value: 'actor', label: t('Caller'), hint: t("A person or an app's access key.") },
  { value: 'owner', label: t('Owner'), hint: t('the agents a person owns') },
  { value: 'provider', label: t('Provider') },
  { value: 'model', label: t('Model') },
])
// Whole English sentences for each scope type, so Korean orders the noun its own way.
type NamedScope = Exclude<ScopeType, 'all'>
const WHICH_TEXT: Record<NamedScope, string> = {
  namespace: 'Which app', actor: 'Which caller', owner: 'Which owner', provider: 'Which provider', model: 'Which model',
}
const NAME_LABEL_TEXT: Record<NamedScope, string> = {
  namespace: "The app's name", actor: "The caller's name", owner: "The owner's name", provider: "The provider's name", model: "The model's name",
}
const NAME_MISSING_TEXT: Record<NamedScope, string> = {
  namespace: "the app's name", actor: "the caller's name", owner: "the owner's name", provider: "the provider's name", model: "the model's name",
}
const NAME_PLACEHOLDER_TEXT: Record<NamedScope, string> = {
  namespace: 'app name', actor: 'caller name', owner: 'owner name', provider: 'provider name', model: 'model name',
}
const CAP_WHY_TEXT: Record<TimeWindow, string> = {
  hour: 'Calls in this scope are blocked from the moment the spending limit is reached until the hour ends or an admin raises the spending limit.',
  day: 'Calls in this scope are blocked from the moment the spending limit is reached until the day ends or an admin raises the spending limit.',
  month: 'Calls in this scope are blocked from the moment the spending limit is reached until the month ends or an admin raises the spending limit.',
}
const scopeKey = computed<NamedScope | null>(() => (form.scopeType === 'all' ? null : form.scopeType))
const whichText = computed(() => (scopeKey.value ? t(WHICH_TEXT[scopeKey.value]) : ''))
const nameLabel = computed(() => (scopeKey.value ? t(NAME_LABEL_TEXT[scopeKey.value]) : ''))
const namePlaceholder = computed(() => (scopeKey.value ? t(NAME_PLACEHOLDER_TEXT[scopeKey.value]) : ''))
const capWhy = computed(() => t(CAP_WHY_TEXT[form.window]))
const ownerScope = computed(() => form.scopeType === 'actor' || form.scopeType === 'owner')

const recipientList = computed(() => form.recipients.split(/[,;\s]+/).map((s) => s.trim()).filter(Boolean))
const thresholdNumber = computed(() => {
  const n = Number(form.threshold.replace(/[$,\s]/g, ''))
  return form.threshold.trim() !== '' && Number.isFinite(n) && n > 0 ? n : null
})
const scopeValueOut = computed(() => (form.scopeType === 'all' ? null : form.each ? '*' : form.scopeValue.trim()))

const sentence = computed(() => alertSentence({
  kind: form.kind, scopeType: form.scopeType, scopeValue: scopeValueOut.value, metric: form.metric, window: form.window,
  threshold: thresholdNumber.value, recipients: recipientList.value, notifyOwner: form.notifyOwner && ownerScope.value,
}, scopeName))

function setKind(k: AlertKind) { form.kind = k }
function setMetric(m: Metric) { form.metric = m }
function setWindow(w: TimeWindow) { form.window = w }
function setEach(each: boolean) { form.each = each }
function setScope(v: string) {
  form.scopeType = v as ScopeType
  if (!ownerScope.value) form.notifyOwner = false
}

/** What is still missing, named, so a save can say what to fill in. */
function missing(): string[] {
  const out: string[] = []
  if (form.name.trim() === '') out.push(t('a name'))
  if (scopeKey.value && !form.each && form.scopeValue.trim() === '') out.push(t(NAME_MISSING_TEXT[scopeKey.value]))
  if (thresholdNumber.value === null) out.push(form.metric === 'spend' ? t('the amount') : t('the number of calls'))
  if (recipientList.value.length === 0 && !(form.notifyOwner && ownerScope.value)) out.push(t('at least one email address'))
  return out
}

async function onSave() {
  formError.value = null
  const gaps = missing()
  if (gaps.length) { formError.value = t('Add {list}.', { list: gaps.join(', ') }); return }
  if (recipientList.value.length > MAX_RECIPIENTS) { formError.value = t('A rule can email at most {max} addresses.', { max: MAX_RECIPIENTS }); return }
  const body = {
    name: form.name.trim(), kind: form.kind, scopeType: form.scopeType, scopeValue: scopeValueOut.value,
    metric: form.metric, window: form.window, threshold: thresholdNumber.value!, recipients: recipientList.value,
    notifyOwner: form.notifyOwner && ownerScope.value, enabled: form.enabled,
  }
  saving.value = true
  try {
    if (editing.value) await api(`/alert-rules/${encodeURIComponent(editing.value.id)}`, { method: 'PATCH', body })
    else await api('/alert-rules', { body })
    toast(t('Saved: {sentence}', { sentence: sentence.value }))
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
    await api(`/alert-rules/${encodeURIComponent(r.id)}`, { method: 'DELETE' })
    toast(t('Deleted {name}', { name: r.name }))
    onClosePanel()
    await loadRules()
  } catch (e) {
    formError.value = e instanceof ApiError ? e : t('The rule was not deleted.')
  } finally {
    deleting.value = false
  }
}

// ---- unusual usage
const uForm = reactive({ enabled: true, multiplier: '', floor: '' })
const uSaving = ref(false)
const uError = ref<ApiError | string | null>(null)
const uSaved = ref('')
function resetUnusualForm() {
  const u = unusual.value
  if (!u) return
  uForm.enabled = u.enabled
  uForm.multiplier = String(u.multiplier)
  uForm.floor = String(u.floorUsd)
}
const uMultiplier = computed(() => { const n = Number(uForm.multiplier); return uForm.multiplier.trim() !== '' && Number.isFinite(n) ? n : null })
const uFloor = computed(() => { const n = Number(uForm.floor.replace(/[$,\s]/g, '')); return uForm.floor.trim() !== '' && Number.isFinite(n) ? n : null })
const uSentence = computed(() => {
  if (!uForm.enabled) return t('Off. No unusual-usage emails are sent. Alert rules and spending limits still run.')
  const m = uMultiplier.value
  const f = uFloor.value
  return t('An hour is unusual when an app or a caller spends more than its usual amount for that hour plus {m} times the usual spread, and more than {f}.', {
    m: m ?? '…', f: f === null ? '…' : money(f),
  })
})

function onUnusualToggle() { uForm.enabled = !uForm.enabled }
async function onSaveUnusual() {
  uSaved.value = ''
  uError.value = null
  const m = uMultiplier.value
  const f = uFloor.value
  if (m === null || m <= 1) { uError.value = t('The multiplier must be a number above 1.'); return }
  if (f === null || f < 0) { uError.value = t('The floor must be $0 or more.'); return }
  uSaving.value = true
  try {
    await api('/unusual', { method: 'PUT', body: { enabled: uForm.enabled, multiplier: m, floorUsd: f } })
    unusual.value = { enabled: uForm.enabled, multiplier: m, floorUsd: f }
    uSaved.value = uForm.enabled ? t('Saved. Unusual usage is checked every hour.') : t('Saved. Unusual usage is off.')
  } catch (e) {
    uError.value = e instanceof ApiError ? e : t('The settings were not saved.')
  } finally {
    uSaving.value = false
  }
}

// ---- history
const EVENT_TEXT: Record<AlertEvent['kind'], string> = { breach: 'Passed', recovery: 'Cleared', unusual: 'Unusual' }
const EVENT_LOWER_TEXT: Record<AlertEvent['kind'], string> = { breach: 'passed', recovery: 'cleared', unusual: 'unusual' }
const historyColumns = computed<GwColumn<AlertEvent>[]>(() => [
  { key: 'time', label: t('Time'), format: (e) => shortTime(e.time), width: '120px' },
  { key: 'ruleId', label: t('Rule and scope'), phone: 'main' },
  { key: 'kind', label: t('Event'), format: (e) => t(EVENT_TEXT[e.kind]) },
  { key: 'value', label: t('Value'), numeric: true, phone: 'main', format: (e) => valueText(e, e.value) },
  { key: 'emailed', label: t('Email'), format: (e) => (e.emailed ? t('Sent') : t('Not sent: {reason}', { reason: e.emailError ?? t('no reason recorded') })) },
  { key: 'link', label: '', format: () => '' },
])

/**
 * The phone's second line: the event kind, then whether it emailed. "Not sent" and the reason are
 * their own parts, the same way the desktop cell-emailed cell shows them, so the line never joins
 * them with the raw "Not sent: {reason}" colon.
 */
function historySub(e: AlertEvent): string[] {
  const parts = [t(EVENT_TEXT[e.kind])]
  if (e.emailed) parts.push(t('Sent'))
  else parts.push(t('Not sent'), e.emailError ?? t('no reason recorded'))
  return parts
}

function ruleOf(e: AlertEvent): AlertRule | null {
  return e.ruleId ? ruleById.value.get(e.ruleId) ?? null : null
}
function ruleName(e: AlertEvent): string {
  if (e.kind === 'unusual') return t('Unusual usage')
  return ruleOf(e)?.name ?? t('A deleted rule')
}
function valueText(e: AlertEvent, n: number): string {
  const metric = e.kind === 'unusual' ? 'spend' : ruleOf(e)?.metric
  if (metric === 'spend') return money(n)
  if (metric === 'calls') return count(n)
  return Number.isFinite(n) ? n.toLocaleString('en-US', { maximumFractionDigits: 2 }) : DASH
}
function recentText(e: AlertEvent): string {
  // A breach with its rule still around gets the fuller sentence (what happens next, and whether
  // calls are blocked). A deleted rule has no metric, window or kind to build that from.
  const rule = ruleOf(e)
  if (e.kind === 'breach' && rule) return breachText(e, rule, scopeName)
  return t('{scope} · {event} at {value}, limit {limit}', {
    scope: eventScopeText(e.scope, scopeName), event: t(EVENT_LOWER_TEXT[e.kind]), value: valueText(e, e.value), limit: valueText(e, e.threshold),
  })
}
function limitOf(e: AlertEvent): string {
  return t('limit {value}', { value: valueText(e, e.threshold) })
}
function logsLink(e: AlertEvent) {
  return { path: '/logs', query: eventLogsQuery(e, ruleOf(e)?.window ?? null) }
}
// The last few events, for the Rules tab. The full list is the History tab.
const RECENT_COUNT = 4
const recent = computed(() => events.value.slice(0, RECENT_COUNT))
function onMoreEvents() { void loadEvents(true) }
function onRetryRules() { void loadRules() }
function onRetryEvents() { void loadEvents() }
function onRetryUnusual() { void loadUnusual() }
</script>

<template>
  <GwShell>
    <div class="cfg">
      <header class="title-row">
        <div>
          <h1>{{ t('Alerts') }}</h1>
          <p class="sub">
            {{ finding }}
            <template v-if="!isAdmin">{{ ' ' }}{{ t('Only an admin can change these.') }}</template>
            <RouterLink v-if="emailWorks === false" class="card-link" to="/settings">{{ t('Set up email') }}</RouterLink>
          </p>
        </div>
        <GwButton v-if="isAdmin" variant="primary" @click="onNew">{{ t('New alert or limit') }}</GwButton>
      </header>

      <div class="tabs" role="tablist" :aria-label="t('Alerts')" @keydown="onTabKey">
        <button
          v-for="item in tabs" :id="`tab-${item.id}`" :key="item.id" type="button" role="tab"
          :aria-selected="tab === item.id" :aria-controls="`pane-${item.id}`" :tabindex="tab === item.id ? 0 : -1" @click="onTab(item.id)"
        >
          {{ t(item.label) }}<span v-if="item.id === 'rules' && !rulesLoading && !rulesError" class="count">{{ count(rules.length) }}</span><span v-if="item.id === 'unusual' && unusual" class="count">{{ unusual.enabled ? t('On') : t('Off') }}</span>
        </button>
      </div>

      <!-- Rules -->
      <section v-if="tab === 'rules'" id="pane-rules" role="tabpanel" aria-labelledby="tab-rules" class="pane">
        <div class="panel table-panel">
          <GwTable
            :columns="columns" :rows="rules" :loading="rulesLoading" :error="rulesError" :loading-rows="4"
            :caption="t('Alerts and spending limits')" :empty-text="rulesEmptyText"
            :phone-sub="ruleSub" :selectable="isAdmin" :selected-key="openId" @select="onSelect" @retry="onRetryRules"
          >
            <template #cell-name="{ row }">
              <span class="rule-name">{{ row.name }}</span>
              <span class="sub sentence-sub">{{ alertSentence(row, scopeName) }}</span>
            </template>
            <template #cell-kind="{ row }">
              <span class="pill">{{ row.kind === 'cap' ? t('Spending limit') : t('Alert') }}</span>
            </template>
            <template #cell-threshold="{ row }">
              <span class="nowrap">{{ limitText(row.metric, row.threshold, row.window) }}</span>
            </template>
            <template #cell-enabled="{ row }">
              <input
                v-if="isAdmin"
                type="checkbox" role="switch" class="switch" :checked="row.enabled" :disabled="toggling === row.id"
                :aria-label="ruleStateText(row.name, row.enabled)" @click.stop="onToggle(row)" @keydown.stop
              />
              <span v-else>{{ row.enabled ? t('On') : t('Off') }}</span>
            </template>
            <template v-if="isAdmin" #empty>
              <GwButton variant="outline" @click="onNew">{{ t('New alert or limit') }}</GwButton>
            </template>
          </GwTable>
        </div>
        <div class="below">
          <section class="panel recent" aria-labelledby="recent-title">
            <header>
              <h2 id="recent-title">{{ t('Last alerts') }}</h2>
              <button type="button" class="card-link" @click="onTab('history')">{{ t('All history') }}</button>
            </header>
            <ul v-if="eventsLoading" class="rows" aria-busy="true">
              <li v-for="i in 3" :key="i" class="row"><span class="skeleton line" /></li>
            </ul>
            <div v-else-if="eventsError" class="block-error inline" role="alert">
              <p><span class="err-dot" aria-hidden="true" />{{ eventsError.message }}</p>
              <button type="button" class="card-link" @click="onRetryEvents">{{ t('Retry') }}</button>
            </div>
            <p v-else-if="events.length === 0" class="empty">{{ t('Nothing has fired yet. Alerts, spending limits and unusual usage show here when they do.') }}</p>
            <ul v-else class="rows">
              <li v-for="e in recent" :key="e.id" class="row recent-row">
                <span class="recent-main">
                  <span class="rule-name">{{ ruleName(e) }}</span>
                  <span class="sub">{{ recentText(e) }}</span>
                </span>
                <span class="recent-side">
                  <span class="num">{{ shortTime(e.time) }}</span>
                  <span class="sub">{{ e.emailed ? t('Emailed') : t('Not emailed') }}</span>
                </span>
              </li>
            </ul>
          </section>
          <aside class="explain" aria-labelledby="count-title">
            <h2 id="count-title">{{ t('How limits count') }}</h2>
            <ul>
              <li>{{ t('Spend is counted from recorded calls. A day runs from 00:00 to 24:00 UTC.') }}</li>
              <li>{{ t('Calls already running when a spending limit is reached still finish, so spend can pass a spending limit by their cost.') }}</li>
              <li>{{ t('A failed try that a provider may have billed is not counted.') }}</li>
              <li>{{ t('Each app or caller gets at most one email an hour.') }}</li>
            </ul>
          </aside>
        </div>
      </section>

      <!-- Unusual usage -->
      <section v-else-if="tab === 'unusual'" id="pane-unusual" role="tabpanel" aria-labelledby="tab-unusual" class="pane">
        <div v-if="unusualError" class="panel block-error" role="alert">
          <p><span class="err-dot" aria-hidden="true" />{{ unusualError.message }} <span class="muted">{{ unusualError.fix }}</span></p>
          <button type="button" class="card-link" @click="onRetryUnusual">{{ t('Retry') }}</button>
        </div>
        <div v-else class="unusual-grid">
          <form class="panel unusual-form" novalidate @submit.prevent="onSaveUnusual">
            <div class="switch-row">
              <div>
                <h2 id="u-title">{{ uForm.enabled ? t('Unusual-usage alerts are on') : t('Unusual-usage alerts are off') }}</h2>
                <p class="muted">{{ t('Checked once an hour, on the hour that just ended.') }}</p>
              </div>
              <input type="checkbox" role="switch" class="switch" :checked="uForm.enabled" :disabled="!unusual" aria-labelledby="u-title" @change="onUnusualToggle" />
            </div>
            <div class="field-pair">
              <GwField :label="t('Multiplier')" :hint="t('How many times the usual spread an hour may pass. Higher sends fewer emails.')">
                <template #default="{ id, describedBy }">
                  <input :id="id" v-model="uForm.multiplier" class="input num" inputmode="decimal" :disabled="!unusual || !uForm.enabled" :aria-describedby="describedBy" />
                </template>
              </GwField>
              <GwField :label="t('Floor')" :hint="t('An hour under this spend never alerts, however unusual.')">
                <template #default="{ id, describedBy }">
                  <div class="with-prefix">
                    <span class="prefix" aria-hidden="true">$</span>
                    <input :id="id" v-model="uForm.floor" class="input num" inputmode="decimal" :disabled="!unusual || !uForm.enabled" :aria-describedby="describedBy" />
                  </div>
                </template>
              </GwField>
            </div>
            <p class="sentence" aria-live="polite">{{ uSentence }}</p>
            <p v-if="uError" class="form-error" role="alert">
              {{ typeof uError === 'string' ? uError : uError.message }} <span v-if="typeof uError !== 'string'" class="fix">{{ uError.fix }}</span>
            </p>
            <div class="form-foot">
              <p class="result" aria-live="polite">{{ uSaved }}</p>
              <GwButton type="submit" variant="outline" :busy="uSaving" :disabled="!unusual">{{ t('Save') }}</GwButton>
            </div>
          </form>
          <aside class="explain">
            <h2>{{ t('How it works') }}</h2>
            <ul>
              <li>{{ t('Each app and each caller is compared with its own spend in the same hour on each of the last four weeks.') }}</li>
              <li>{{ t("The email goes to every admin, and to an agent's owner when the caller is an agent.") }}</li>
              <li>{{ t('A new app or caller needs two weeks of its own history first, so it gets no unusual-usage alert for about two weeks.') }}</li>
              <li>{{ t('When past weeks were flat, any rise above the floor alerts.') }}</li>
            </ul>
          </aside>
        </div>
      </section>

      <!-- History -->
      <section v-else id="pane-history" role="tabpanel" aria-labelledby="tab-history" class="pane">
        <div class="panel table-panel">
          <GwTable
            :columns="historyColumns" :rows="events" :loading="eventsLoading" :error="eventsError" :loading-rows="6"
            :caption="t('Alert history')" :empty-text="t('No alerts have fired yet. Rules, spending limits, and unusual usage write here when they do.')"
            :phone-sub="historySub" @retry="onRetryEvents"
          >
            <template #cell-ruleId="{ row }">
              <span class="rule-name">{{ ruleName(row) }}</span>
              <span class="sub">{{ eventScopeText(row.scope, scopeName) }}</span>
            </template>
            <template #cell-kind="{ row }">
              <span class="pill" :class="{ neg: row.kind === 'breach' && ruleOf(row)?.kind === 'cap' }">{{ t(EVENT_TEXT[row.kind]) }}</span>
            </template>
            <template #cell-value="{ row }">
              <span>{{ valueText(row, row.value) }}</span>
              <span class="sub">{{ limitOf(row) }}</span>
            </template>
            <template #cell-emailed="{ row }">
              <span v-if="row.emailed">{{ t('Sent') }}</span>
              <span v-else class="not-sent">{{ t('Not sent') }}<span class="sub">{{ row.emailError ?? t('no reason recorded') }}</span></span>
            </template>
            <template #cell-link="{ row }">
              <RouterLink class="card-link" :to="logsLink(row)">{{ t('Calls') }}</RouterLink>
            </template>
          </GwTable>
          <div v-if="eventsCursor" class="more">
            <GwButton variant="outline" :busy="eventsMore" @click="onMoreEvents">{{ t('Load more') }}</GwButton>
          </div>
        </div>
      </section>

      <GwPanel :open="panelOpen" :title="editing ? t('Edit alert or limit') : t('New alert or limit')" @close="onClosePanel">
        <form id="alert-form" class="rule-form" novalidate @submit.prevent="onSave">
          <p v-if="emailWorks === false" class="notice" role="status">
            {{ t('Email is not set up, so this shows only on this page.') }}
            <RouterLink class="card-link" to="/settings">{{ t('Set up email') }}</RouterLink>
          </p>
          <p class="sentence" aria-live="polite">
            {{ sentence }}
            <span v-if="form.kind === 'cap'" class="why">{{ capWhy }}</span>
          </p>

          <GwField :label="t('Name')" :hint="t('Shown in the email subject.')">
            <template #default="{ id, describedBy }">
              <input :id="id" v-model="form.name" class="input" maxlength="100" autocomplete="off" :aria-describedby="describedBy" />
            </template>
          </GwField>

          <div class="field">
            <span id="kind-label" class="label">{{ t('Kind') }}</span>
            <div class="segmented" role="group" aria-labelledby="kind-label">
              <button type="button" :aria-pressed="form.kind === 'alert'" @click="setKind('alert')">{{ t('Alert') }}</button>
              <button type="button" :aria-pressed="form.kind === 'cap'" @click="setKind('cap')">{{ t('Spending limit') }}</button>
            </div>
            <p class="hint">{{ form.kind === 'cap' ? t('A spending limit emails and blocks calls.') : t('An alert only emails. Calls go on.') }}</p>
          </div>

          <GwField :label="t('Watch')">
            <template #default="{ id, describedBy }">
              <GwSelect :id="id" :model-value="form.scopeType" :options="scopeOptions" :aria-describedby="describedBy" @update:model-value="setScope" />
            </template>
          </GwField>

          <div v-if="form.scopeType !== 'all'" class="field">
            <span id="which-label" class="label">{{ whichText }}</span>
            <div class="segmented" role="group" aria-labelledby="which-label">
              <button type="button" :aria-pressed="form.each" @click="setEach(true)">{{ t('Each one on its own') }}</button>
              <button type="button" :aria-pressed="!form.each" @click="setEach(false)">{{ t('One by name') }}</button>
            </div>
            <template v-if="!form.each">
              <input
                v-model="form.scopeValue" class="input" :list="`suggest-${form.scopeType}`" autocomplete="off"
                :aria-label="nameLabel" :placeholder="namePlaceholder"
              />
              <datalist :id="`suggest-${form.scopeType}`">
                <option v-for="s in suggestions[form.scopeType] ?? []" :key="s" :value="s" :label="scopeKey ? scopeName(scopeKey, s) : s" />
              </datalist>
            </template>
          </div>

          <div class="field-pair">
            <div class="field">
              <span id="metric-label" class="label">{{ t('Measure') }}</span>
              <div class="segmented" role="group" aria-labelledby="metric-label">
                <button type="button" :aria-pressed="form.metric === 'spend'" @click="setMetric('spend')">{{ t('Spend') }}</button>
                <button type="button" :aria-pressed="form.metric === 'calls'" @click="setMetric('calls')">{{ t('Calls') }}</button>
              </div>
            </div>
            <div class="field">
              <span id="window-label" class="label">{{ t('Per') }}</span>
              <div class="segmented" role="group" aria-labelledby="window-label">
                <button type="button" :aria-pressed="form.window === 'hour'" @click="setWindow('hour')">{{ t('Hour') }}</button>
                <button type="button" :aria-pressed="form.window === 'day'" @click="setWindow('day')">{{ t('Day') }}</button>
                <button type="button" :aria-pressed="form.window === 'month'" @click="setWindow('month')">{{ t('Month') }}</button>
              </div>
            </div>
          </div>

          <GwField :label="form.metric === 'spend' ? t('Amount') : t('Number of calls')" :hint="t('A day, an hour or a month runs on the UTC clock.')">
            <template #default="{ id, describedBy }">
              <div class="with-prefix">
                <span v-if="form.metric === 'spend'" class="prefix" aria-hidden="true">$</span>
                <input :id="id" v-model="form.threshold" class="input num" inputmode="decimal" autocomplete="off" :aria-describedby="describedBy" />
              </div>
            </template>
          </GwField>

          <GwField :label="t('Email')" :hint="t('Addresses separated by commas, up to 20.')">
            <template #default="{ id, describedBy }">
              <input :id="id" v-model="form.recipients" class="input" type="text" inputmode="email" autocomplete="off" :aria-describedby="describedBy" />
            </template>
          </GwField>
          <label v-if="ownerScope" class="check">
            <input v-model="form.notifyOwner" type="checkbox" />
            <span>{{ t('Also email the owner of the agent') }}</span>
          </label>
          <label v-if="editing" class="check">
            <input v-model="form.enabled" type="checkbox" />
            <span>{{ t('Rule is on') }}</span>
          </label>

          <p v-if="formError" class="form-error" role="alert">
            {{ typeof formError === 'string' ? formError : formError.message }} <span v-if="typeof formError !== 'string'" class="fix">{{ formError.fix }}</span>
          </p>

          <div v-if="editing" class="danger-zone">
            <template v-if="!confirmDelete">
              <p>{{ editing.kind === 'cap' ? t("Deleting stops this rule's emails and lifts its block. Its history stays.") : t("Deleting stops this rule's emails. Its history stays.") }}</p>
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
          <GwButton variant="primary" type="submit" form="alert-form" :busy="saving">{{ editing ? t('Save rule') : t('Add rule') }}</GwButton>
        </template>
      </GwPanel>
    </div>
  </GwShell>
</template>

<style scoped>
.pane { display: grid; gap: var(--gap); }
.table-panel { padding: 8px var(--card-pad); }
.rule-name { font-weight: 500; }
.nowrap { white-space: nowrap; }
.sentence-sub { max-width: 64ch; font-size: 13px; line-height: 19px; }
.below { display: grid; grid-template-columns: minmax(0, 7fr) minmax(0, 5fr); gap: var(--gap); align-items: start; }
.recent .rows { margin-top: -8px; }
.recent-row { justify-content: space-between; }
.recent-main { display: grid; min-width: 0; }
.recent-side { display: grid; flex: none; text-align: right; }
.sub { color: var(--muted); font-size: 13px; line-height: 19px; }
.recent .empty { min-height: 64px; }
.block-error.inline { margin: 0; }
.skeleton.line { width: 50%; }
.more { display: flex; justify-content: center; padding: 12px 0 8px; }
.not-sent { color: var(--text); }

.unusual-grid { display: grid; grid-template-columns: minmax(0, 7fr) minmax(0, 5fr); gap: var(--gap); align-items: start; }
.unusual-form { display: grid; gap: 20px; }
.unusual-form h2 { font-size: var(--fs-section); line-height: 24px; font-weight: 600; }
.explain { padding: var(--card-pad); }
.explain h2 { font-size: var(--fs-body); font-weight: 600; margin-bottom: 8px; }
.explain ul { display: grid; gap: 8px; padding-left: 18px; color: var(--muted); }

.rule-form { display: grid; gap: 16px; }
.label { font-weight: 500; }
.field .hint { color: var(--muted); font-size: var(--fs-small); line-height: 18px; }
.with-prefix { position: relative; }
.with-prefix .prefix { position: absolute; left: 12px; top: 50%; transform: translateY(-50%); color: var(--muted); }
.with-prefix .prefix + .input { padding-left: 26px; }
.form-error { color: var(--negative); font-size: var(--fs-small); line-height: 18px; }
.form-error .fix { color: var(--text); }
.form-foot { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
.result { color: var(--muted); }
.confirm-row { display: flex; gap: 8px; }

@media (max-width: 860px) {
  .unusual-grid, .below { grid-template-columns: minmax(0, 1fr); }
  .explain { padding: 0 4px; }
  .tabs { overflow-x: auto; }
}
</style>
