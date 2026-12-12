<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { api, ApiError, type GatewayToken, type Namespace, type Page } from '../api'
import {
  alertSentence, eventLogsQuery, eventScopeText, limitText, ruleAutoName, usagePercent, usageText,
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
import { onShow } from '../use-load'
import './config-pages.css'

// Alerts. The screen's question: "What will email us, and what did?"
// Three tabs, kept in the URL (?tab=): the alert rules and caps in one table, the unusual-usage
// check, and the history of alert events with whether each email went out. The open rule is in the
// URL too (?rule=<id> or ?rule=new), so a link opens the same panel. A new rule's link may say what
// to fill in: ?rule=new&kind=cap&actor=<caller>, &namespace=<app>, or &scope=all for the whole
// gateway (Overview's "No limit on total spend" uses that one).
// Spending limits set on access keys (the older kind) are listed read-only under the rules, for every role.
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

/** `quiet` is the background refresh: no loading state, and a failure keeps what is on screen. */
async function loadRules(quiet = false) {
  if (!quiet) {
    rulesLoading.value = true
    rulesError.value = null
  }
  try {
    const res = await api<{ rules: AlertRule[]; keyLimits?: KeyLimit[] }>('/alert-rules')
    rules.value = res.rules
    rulesError.value = null
    if (Array.isArray(res.keyLimits)) keyLimits.value = res.keyLimits
    else void loadKeyLimitsFromTokens()
  } catch (e) {
    if (!quiet) rulesError.value = asError(e, 'The alerts did not load.')
  } finally {
    rulesLoading.value = false
  }
}

async function loadEvents(more = false, quiet = false) {
  if (more) eventsMore.value = true
  else if (!quiet) eventsLoading.value = true
  if (!quiet) eventsError.value = null
  try {
    const page = await api<{ events: AlertEvent[]; nextCursor: string | null }>('/alert-events', {
      query: { limit: HISTORY_PAGE, cursor: more ? eventsCursor.value : null },
    })
    events.value = more ? [...events.value, ...page.events] : page.events
    eventsCursor.value = page.nextCursor
    eventsError.value = null
  } catch (e) {
    if (!quiet) eventsError.value = asError(e, 'The alert history did not load.')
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

// Spending limits set on an access key's own form (older keys). They block calls but never email, and
// they are not moved into rules, so the page lists them as they are. GET /alert-rules sends them as
// keyLimits to every role, so a viewer sees why calls were blocked. An older gateway leaves keyLimits
// out: then an admin reads them from /tokens, and anyone else sees none.
interface KeyLimit { label: string; caller: string; dailyUsd: number | null; monthlyUsd: number | null }
const keyLimits = ref<KeyLimit[]>([])
async function loadKeyLimitsFromTokens() {
  if (!isAdmin.value) return
  try {
    const now = Date.now()
    const page = await api<Page<GatewayToken>>('/tokens', { query: { limit: 200 } })
    keyLimits.value = page.items
      .filter((k) => (k.daily_cap_usd !== null || k.monthly_cap_usd !== null) && k.revoked_at === null && (k.expires_at === null || k.expires_at > now))
      .map((k) => ({ label: k.label, caller: k.actor_id, dailyUsd: k.daily_cap_usd, monthlyUsd: k.monthly_cap_usd }))
  } catch { /* the rules above still show; this list only adds to them */ }
}

// The apps, oldest name first, so a new spending limit can start on the first one.
const apps = ref<string[]>([])
async function loadApps() {
  if (!isAdmin.value) return
  try {
    apps.value = (await api<Page<Namespace>>('/namespaces', { query: { limit: 200 } })).items.map((n) => n.name)
  } catch { /* the app is typed by name instead */ }
}

// Who may change a rule, for a viewer who opens one from an alert email.
const admins = ref<{ name: string; email: string }[]>([])
async function loadAdmins() {
  if (isAdmin.value) return
  try {
    admins.value = (await api<{ admins?: { name: string; email: string }[] }>('/me')).admins ?? []
  } catch { /* the sentence then names no one */ }
}

function loadAll() {
  void loadEmail()
  void loadRules()
  void loadEvents()
  void loadUnusual()
  void loadSuggestions()
  void loadApps()
  void loadAdmins()
  void loadPeople().then((p) => { people.value = p })
}
// Coming back to the page refreshes the lists quietly. The open rule panel keeps what is typed in it
// (it refills only when another rule opens), and the unusual-usage form is left alone while it has
// unsaved changes. A second page of history stays as it is.
function refreshAll() {
  void loadEmail()
  void loadRules(true)
  if (!eventsCursor.value || events.value.length <= HISTORY_PAGE) void loadEvents(false, true)
  if (!unusualDirty.value) void loadUnusual()
}
onShow(loadAll, refreshAll)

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
  if (!eventsLoading.value && !eventsError.value && events.value.length === 0) return t('{on}. Nothing has fired yet.', { on })
  return t('{on}.', { on })
})
/** The latest alert, in the subtitle, as a link to the History tab. The full list is on that tab. */
const lastAlert = computed(() => {
  const last = events.value[0]
  if (rulesLoading.value || !last) return null
  const name = ruleName(last)
  const time = shortTime(last.time)
  if (last.emailed) return t('The last alert was {name}, {time}. It was emailed.', { name, time })
  return t('The last alert was {name}, {time}. It was not emailed, because {reason}.', { name, time, reason: last.emailError ?? t('no reason recorded') })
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
/** The limit cell's words: how far into the limit it is when the gateway says, else the limit itself. */
function limitCell(r: AlertRule): string {
  return usageText(r) ?? limitText(r.metric, r.threshold, r.window)
}
/** The meter's fill as a 0-1 share of the track, capped at a full bar; null draws no meter. The
 * meter animates this as a transform, not a width. */
function meterScale(r: AlertRule): number | null {
  const pct = usagePercent(r)
  return pct === null ? null : Math.min(pct, 100) / 100
}
// The meter turns orange from here, so a limit that is nearly reached stands out before it blocks.
const METER_WARN_PCT = 80
function meterOver(r: AlertRule): boolean {
  return (usagePercent(r) ?? 0) >= METER_WARN_PCT
}

const columns = computed<GwColumn<AlertRule>[]>(() => [
  { key: 'name', label: t('Name'), phone: 'main', width: '48%' },
  { key: 'kind', label: t('Kind'), format: (r) => (r.kind === 'cap' ? t('Spending limit') : t('Alert')) },
  { key: 'threshold', label: t('Limit'), numeric: true, format: limitCell },
  { key: 'enabled', label: t('Status'), format: (r) => (r.enabled ? t('On') : t('Off')) },
])
// A non-admin gets no "add one" invitation, since they cannot add one.
const rulesEmptyText = computed(() => (isAdmin.value
  ? t('No alerts or spending limits yet. Add one to get an email when spend or calls pass an amount.')
  : t('No alerts or spending limits yet.')))

const emailOff = computed(() => emailWorks.value === false)
/** A rule's sentence in the list. With email off, the "and email ..." part is left out. */
function rowSentence(r: AlertRule): string {
  return alertSentence(r, scopeName, emailOff.value)
}

/** The phone's second line: the limit first, then kind and status, with no labels. */
function ruleSub(r: AlertRule): string[] {
  return [limitCell(r), r.kind === 'cap' ? t('Spending limit') : t('Alert'), r.enabled ? t('On') : t('Off')]
}

/** A key's own limits as one line: "$5.00 a day, $50.00 a month", after the caller when the label does not name it. */
function keyLimitText(k: KeyLimit): string {
  const amounts = [
    typeof k.dailyUsd === 'number' ? t('{amount} a day', { amount: money(k.dailyUsd) }) : '',
    typeof k.monthlyUsd === 'number' ? t('{amount} a month', { amount: money(k.monthlyUsd) }) : '',
  ].filter(Boolean).join(', ')
  const caller = scopeName('actor', k.caller)
  return caller && caller !== k.label ? `${caller} · ${amounts}` : amounts
}
function keyCapLink(k: KeyLimit) {
  return { query: { rule: 'new', kind: 'cap', actor: k.caller } }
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
  name: '', kind: 'alert', scopeType: 'all', each: false, scopeValue: '', metric: 'spend', window: 'day',
  threshold: '', recipients: '', notifyOwner: false, enabled: true,
})
const form = reactive<AlertForm>(blankForm())
const formError = ref<ApiError | string | null>(null)
const saving = ref(false)
const confirmDelete = ref(false)
const deleting = ref(false)

const openId = computed(() => (typeof route.query.rule === 'string' ? route.query.rule : null))
const editing = computed(() => (openId.value && openId.value !== 'new' ? ruleById.value.get(openId.value) ?? null : null))
// Only an admin gets the form. Anyone else who opens a rule (from an alert email, say) reads it and
// sees who can change it; a new-rule link does nothing for them.
const panelOpen = computed(() => (isAdmin.value && openId.value === 'new') || editing.value !== null)
const readOnly = computed(() => !isAdmin.value)
const adminsText = computed(() => admins.value.map((a) => (a.name ? `${a.name} (${a.email})` : a.email)).join(', '))

const queryText = (k: string) => (typeof route.query[k] === 'string' ? (route.query[k] as string) : '')
/** A new rule's starting point: the kind and caller or app from the link, the signed-in admin's email. */
function newForm(): Partial<AlertForm> {
  const kind: AlertKind = route.query.kind === 'cap' ? 'cap' : 'alert'
  const out: Partial<AlertForm> = { kind, recipients: session.state?.user?.email ?? '' }
  const actor = queryText('actor')
  const app = queryText('namespace')
  if (actor) Object.assign(out, { scopeType: 'actor', each: false, scopeValue: actor })
  else if (app) Object.assign(out, { scopeType: 'namespace', each: false, scopeValue: app })
  else if (queryText('scope') === 'all') Object.assign(out, { scopeType: 'all', each: false, scopeValue: '' })
  // A spending limit starts on the first app; a plain alert watches the whole gateway.
  else if (kind === 'cap') Object.assign(out, { scopeType: 'namespace', each: false, scopeValue: apps.value[0] ?? '' })
  return out
}

function fillForm() {
  Object.assign(form, blankForm())
  formError.value = null
  confirmDelete.value = false
  const r = editing.value
  if (openId.value === 'new') Object.assign(form, newForm())
  if (!r) return
  Object.assign(form, {
    name: r.name, kind: r.kind, scopeType: r.scopeType, each: r.scopeValue === '*', scopeValue: r.scopeValue === '*' ? '' : (r.scopeValue ?? ''),
    metric: r.metric, window: r.window, threshold: String(r.threshold), recipients: r.recipients.join(', '), notifyOwner: r.notifyOwner, enabled: r.enabled,
  })
}
// Refill only when another rule opens, so a late list load never wipes what is being typed.
watch([openId, () => editing.value?.id, () => route.query.kind, () => route.query.scope], fillForm, { immediate: true })
// The app list can arrive after a new spending limit opened: fill the first app in if the field is still empty.
watch(apps, (list) => {
  if (openId.value === 'new' && form.kind === 'cap' && form.scopeType === 'namespace' && !form.each && form.scopeValue === '' && !queryText('actor')) form.scopeValue = list[0] ?? ''
})

function openPanel(id: string, extra: Record<string, string> = {}) {
  void router.replace({ query: { ...route.query, tab: undefined, rule: id, kind: undefined, actor: undefined, namespace: undefined, scope: undefined, ...extra } })
}
function onNewCap() { openPanel('new', { kind: 'cap' }) }
function onNewAlert() { openPanel('new', { kind: 'alert' }) }
function onSelect(r: AlertRule) { openPanel(r.id) }
function onClosePanel() {
  void router.replace({ query: { ...route.query, rule: undefined, kind: undefined, actor: undefined, namespace: undefined, scope: undefined } })
}
const panelTitle = computed(() => {
  if (editing.value) return readOnly.value ? editing.value.name : (editing.value.kind === 'cap' ? t('Edit spending limit') : t('Edit alert'))
  return form.kind === 'cap' ? t('New spending limit') : t('New alert')
})

const scopeOptions = computed<GwOption[]>(() => [
  { value: 'all', label: t('The whole gateway') },
  { value: 'namespace', label: t('App') },
  { value: 'actor', label: t('Caller'), hint: t("A person or an app's access key.") },
  { value: 'owner', label: t('Owner'), hint: t('the apps and features a person owns') },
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
/** The name a rule saved without one gets, shown in grey in the empty Name field. */
const autoName = computed(() => ruleAutoName({
  scopeType: form.scopeType, scopeValue: scopeValueOut.value, metric: form.metric, window: form.window, threshold: thresholdNumber.value,
}, scopeName))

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
    name: form.name.trim() || autoName.value, kind: form.kind, scopeType: form.scopeType, scopeValue: scopeValueOut.value,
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
const unusualDirty = computed(() => {
  const u = unusual.value
  return !!u && (uForm.enabled !== u.enabled || uForm.multiplier !== String(u.multiplier) || uForm.floor !== String(u.floorUsd))
})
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
function limitOf(e: AlertEvent): string {
  return t('limit {value}', { value: valueText(e, e.threshold) })
}
function logsLink(e: AlertEvent) {
  return { path: '/logs', query: eventLogsQuery(e, ruleOf(e)?.window ?? null) }
}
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
          <div class="kicker">AI Gateway · {{ t('Watch') }}</div>
          <h1 class="page-title">{{ t('Alerts and limits') }}</h1>
          <p class="sub">
            {{ finding }}
            <template v-if="lastAlert">{{ ' ' }}<button type="button" class="link-text" @click="onTab('history')">{{ lastAlert }}</button></template>
            <template v-if="!isAdmin">{{ ' ' }}{{ t('Only an admin can change these.') }}</template>
          </p>
        </div>
        <div v-if="isAdmin" class="title-actions">
          <GwButton variant="outline" @click="onNewAlert">{{ t('New alert') }}</GwButton>
          <GwButton variant="primary" @click="onNewCap">{{ t('New spending limit') }}</GwButton>
        </div>
      </header>

      <div class="tabs" role="tablist" :aria-label="t('Alerts and limits')" @keydown="onTabKey">
        <button
          v-for="item in tabs" :id="`tab-${item.id}`" :key="item.id" type="button" role="tab"
          :aria-selected="tab === item.id" :aria-controls="`pane-${item.id}`" :tabindex="tab === item.id ? 0 : -1" @click="onTab(item.id)"
        >
          {{ t(item.label) }}<span v-if="item.id === 'rules' && !rulesLoading && !rulesError" class="count">{{ count(rules.length) }}</span><span v-if="item.id === 'unusual' && unusual" class="count">{{ unusual.enabled ? t('On') : t('Off') }}</span>
        </button>
      </div>

      <!-- Rules -->
      <section v-if="tab === 'rules'" id="pane-rules" role="tabpanel" aria-labelledby="tab-rules" class="pane">
        <p v-if="emailOff" class="callout" role="status">
          <span>{{ t('Alert emails are off. These rules work, but email no one.') }}</span>
          <RouterLink v-if="isAdmin" class="card-link" to="/settings">{{ t('Set up email') }}</RouterLink>
        </p>
        <GwTable
          :columns="columns" :rows="rules" :loading="rulesLoading" :error="rulesError" :loading-rows="4"
          :caption="t('Alerts and spending limits')" :empty-text="rulesEmptyText"
          :phone-sub="ruleSub" selectable :selected-key="openId" @select="onSelect" @retry="onRetryRules"
        >
          <template #cell-name="{ row }">
            <span class="rule-name">{{ row.name }}</span>
            <span class="sub sentence-sub">{{ rowSentence(row) }}</span>
          </template>
          <template #cell-kind="{ row }">
            <span class="muted">{{ row.kind === 'cap' ? t('Spending limit') : t('Alert') }}</span>
          </template>
          <template #cell-threshold="{ row }">
            <span class="limit-cell">
              <span class="nowrap">{{ limitCell(row) }}</span>
              <span v-if="meterScale(row) !== null" class="meter" :class="{ over: meterOver(row) }" aria-hidden="true"><span :style="{ transform: `scaleX(${meterScale(row) ?? 0})` }" /></span>
            </span>
          </template>
          <template #cell-enabled="{ row }">
            <span class="status-cell">
              <input
                v-if="isAdmin"
                type="checkbox" role="switch" class="switch" :checked="row.enabled" :disabled="toggling === row.id"
                :aria-label="ruleStateText(row.name, row.enabled)" @click.stop="onToggle(row)" @keydown.stop
              />
              <span v-else>{{ row.enabled ? t('On') : t('Off') }}</span>
            </span>
          </template>
          <template v-if="isAdmin" #empty>
            <GwButton variant="outline" @click="onNewCap">{{ t('New spending limit') }}</GwButton>
          </template>
        </GwTable>

        <section v-if="keyLimits.length" class="key-limits" aria-labelledby="key-limits-title">
          <h2 id="key-limits-title">{{ t('Spending limits set on access keys') }}</h2>
          <p class="muted">{{ t('These block calls but send no email. They cannot be changed. To replace one, add a spending limit that emails, then revoke the key and make a new one.') }}</p>
          <ul class="rows">
            <li v-for="(k, i) in keyLimits" :key="i" class="row key-row">
              <span class="key-main">
                <span class="rule-name">{{ k.label }}</span>
                <span class="sub">{{ keyLimitText(k) }}</span>
              </span>
              <span class="key-side">
                <span class="pill">{{ t('No email') }}</span>
                <RouterLink v-if="isAdmin" class="card-link" :to="keyCapLink(k)">{{ t('Add one that emails') }}</RouterLink>
              </span>
            </li>
          </ul>
        </section>

        <aside class="explain rules-explain" aria-labelledby="count-title">
          <h2 id="count-title">{{ t('How limits count') }}</h2>
          <ul>
            <li>{{ t('Spend is counted from recorded calls. A day runs from 00:00 to 24:00 UTC.') }}</li>
            <li>{{ t('Calls already running when a spending limit is reached still finish, so spend can pass a spending limit by their cost.') }}</li>
            <li>{{ t('A failed try that a provider may have billed is not counted.') }}</li>
            <li>{{ t('Each app or caller gets at most one email an hour.') }}</li>
          </ul>
        </aside>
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
              <li>{{ t("The email goes to every admin, and to the key's owner when the caller is an app or feature.") }}</li>
              <li>{{ t('A new app or caller needs two weeks of its own history first, so it gets no unusual-usage alert for about two weeks.') }}</li>
              <li>{{ t('When past weeks were flat, any rise above the floor alerts.') }}</li>
            </ul>
          </aside>
        </div>
      </section>

      <!-- History -->
      <section v-else id="pane-history" role="tabpanel" aria-labelledby="tab-history" class="pane">
        <div>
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

      <GwPanel :open="panelOpen" :title="panelTitle" @close="onClosePanel">
        <div v-if="readOnly && editing" class="rule-form">
          <p class="sentence">{{ rowSentence(editing) }}</p>
          <div v-if="usageText(editing)" class="limit-cell wide">
            <span>{{ usageText(editing) }}</span>
            <span class="meter" :class="{ over: meterOver(editing) }" aria-hidden="true"><span :style="{ transform: `scaleX(${meterScale(editing) ?? 0})` }" /></span>
          </div>
          <p class="muted">
            {{ admins.length ? t('Only an admin can change this. Admins: {names}.', { names: adminsText }) : t('Only an admin can change this.') }}
          </p>
        </div>
        <form v-else id="alert-form" class="rule-form" novalidate @submit.prevent="onSave">
          <p v-if="emailOff" class="callout" role="status">
            <span>{{ t('Email is not set up, so this shows only on this page.') }}</span>
            <RouterLink class="card-link" to="/settings">{{ t('Set up email') }}</RouterLink>
          </p>
          <p class="sentence" aria-live="polite">
            {{ sentence }}
            <span v-if="form.kind === 'cap'" class="why">{{ capWhy }}</span>
          </p>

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
            <span>{{ t("Also email the key's owner") }}</span>
          </label>
          <GwField :label="t('Name')" :hint="t('Optional. Shown in the email subject.')">
            <template #default="{ id, describedBy }">
              <input :id="id" v-model="form.name" class="input" maxlength="100" autocomplete="off" :placeholder="autoName" :aria-describedby="describedBy" />
            </template>
          </GwField>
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
          <GwButton v-if="readOnly" variant="outline" @click="onClosePanel">{{ t('Close') }}</GwButton>
          <template v-else>
            <GwButton variant="ghost" @click="onClosePanel">{{ t('Cancel') }}</GwButton>
            <GwButton variant="primary" type="submit" form="alert-form" :busy="saving">{{ editing ? t('Save') : (form.kind === 'cap' ? t('Add spending limit') : t('Add alert')) }}</GwButton>
          </template>
        </template>
      </GwPanel>
    </div>
  </GwShell>
</template>

<style scoped>
.pane { display: grid; gap: var(--gap); }
.title-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.link-text { padding: 0; border: 0; background: none; color: inherit; font: inherit; text-align: left; text-decoration: underline; text-underline-offset: 3px; cursor: pointer; }
.link-text:hover { color: var(--text); }
.rule-name { font-weight: 500; }
.nowrap { white-space: nowrap; }
.sentence-sub { max-width: 64ch; font-size: 13px; line-height: 19px; }
.limit-cell { display: inline-grid; justify-items: end; min-width: 132px; }
/* The same meter as on Access keys: the text first, the meter under it, right-aligned in the table. */
.limit-cell .meter { margin-left: auto; }
.limit-cell.wide { display: grid; justify-items: start; min-width: 0; }
.limit-cell.wide .meter { margin-left: 0; }
.status-cell { display: inline-flex; align-items: center; gap: 8px; }
.sub { color: var(--muted); font-size: 13px; line-height: 19px; }
.key-limits { display: grid; gap: 4px; margin-top: 8px; }
.key-limits h2 { font-size: var(--fs-section); line-height: 24px; font-weight: 600; }
.key-limits .rows { margin-top: 8px; }
.key-row { justify-content: space-between; border-top: 1px solid var(--rule); }
.key-main { display: grid; min-width: 0; }
.key-side { display: flex; flex: none; align-items: center; gap: 12px; }
.explain.rules-explain { max-width: 72ch; padding: 8px 0 0; }
.block-error.inline { margin: 0; }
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
  .unusual-grid { grid-template-columns: minmax(0, 1fr); }
  .explain { padding: 0 4px; }
  .tabs { overflow-x: auto; }
}
</style>
