<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { TIERS } from '../api'
import { dateInputMs, dateInputValue, fromQuery, PRESETS, presetLabel, rangeText, STATUSES, toQuery, type Filters, type Preset } from '../filters'
import { plural } from '../format'
import { t } from '../i18n'
import { tierName } from '../models-logic'
import { actorName, loadFilterValues, loadPeople, type FilterValues, type Person } from '../reports'
import GwButton from './GwButton.vue'
import GwField from './GwField.vue'
import GwPanel from './GwPanel.vue'
import GwSelect, { type GwOption } from './GwSelect.vue'

// The filter bar Overview and Logs share. It reads and writes the URL query (filters.ts), so the
// pages only watch the route. On a wide screen the range, app, caller and model sit in the
// bar, and "All filters" opens a side panel with every field. On a phone the bar holds the range
// and the "Filters" button; any filter that is set shows as a chip that removes it.
//   <GwFilters />   a page's own view control (not a filter) can go in the slot, at the bar's right end

const route = useRoute()
const router = useRouter()

const filters = computed(() => fromQuery(route.query))
const values = ref<FilterValues>({ namespaces: [], actors: [], owners: [], providers: [], models: [] })
const people = ref<Map<string, Person>>(new Map())
const panelOpen = ref(false)

onMounted(async () => {
  // The bar works without these lists: a value from a link still shows in its control.
  const [v, p] = await Promise.allSettled([loadFilterValues(), loadPeople()])
  if (v.status === 'fulfilled') values.value = v.value
  if (p.status === 'fulfilled') people.value = p.value
})

function apply(change: Partial<Filters>) {
  const next: Filters = { ...filters.value, ...change }
  // The open log row belongs to the old view.
  void router.replace({ query: toQuery(next) })
}

/** Adds a value from the URL that the lists do not hold, so a link's filter always shows. */
function withCurrent(list: string[], current: string | undefined): string[] {
  return current !== undefined && !list.includes(current) ? [current, ...list] : list
}

const name = (id: string) => actorName(id, people.value) ?? id

// ---- range ----
const rangeOptions = computed<GwOption[]>(() => [
  ...PRESETS.map((p) => ({ value: p, label: presetLabel(p) })),
  { value: 'custom', label: filters.value.range === 'custom' ? rangeText(filters.value) : t('Custom range') },
])

function onRange(v: string) {
  if (v === 'custom') {
    panelOpen.value = true
    return
  }
  apply({ range: v as Preset, from: undefined, to: undefined })
}

const fromDate = computed(() => (filters.value.range === 'custom' && filters.value.from !== undefined ? dateInputValue(filters.value.from) : ''))
// "to" is the end of the last day shown, so the input shows the day before it.
const toDate = computed(() => (filters.value.range === 'custom' && filters.value.to !== undefined ? dateInputValue(filters.value.to - 1) : ''))
const dateError = ref<string | null>(null)

function onDates(e: Event) {
  const form = (e.target as HTMLElement).closest('.dates')
  const from = dateInputMs((form?.querySelector<HTMLInputElement>('[name="from"]')?.value) ?? '')
  const lastDay = dateInputMs((form?.querySelector<HTMLInputElement>('[name="to"]')?.value) ?? '')
  if (from === undefined) return
  const to = lastDay === undefined ? undefined : new Date(lastDay).setDate(new Date(lastDay).getDate() + 1)
  if (to !== undefined && to <= from) {
    dateError.value = t('The last day comes before the first day.')
    return
  }
  dateError.value = null
  apply({ range: 'custom', from, to })
}

// ---- app: a prefix covers an app and its children; "exact" (from a link) only the one ----
const namespaceValue = computed(() => {
  const f = filters.value
  if (f.namespaceExact !== undefined) return `e:${f.namespaceExact}`
  return f.namespace !== undefined ? `p:${f.namespace}` : ''
})

const namespaceOptions = computed<GwOption[]>(() => {
  const names = values.value.namespaces
  // A first part shared by two or more apps is offered too: "support" covers support.chat and support.email.
  const parents = new Map<string, number>()
  for (const n of names) {
    const top = n.split('.')[0]!
    if (top !== n) parents.set(top, (parents.get(top) ?? 0) + 1)
  }
  const opts: GwOption[] = [{ value: '', label: t('All apps') }]
  const seen = new Set<string>()
  for (const n of names) {
    const top = n.split('.')[0]!
    if ((parents.get(top) ?? 0) >= 2 && !seen.has(top)) {
      seen.add(top)
      opts.push({ value: `p:${top}`, label: `${top}.*`, hint: plural(parents.get(top) ?? 0, 'app') })
    }
    opts.push({ value: `p:${n}`, label: n })
  }
  const f = filters.value
  if (f.namespace !== undefined && !opts.some((o) => o.value === `p:${f.namespace}`)) opts.splice(1, 0, { value: `p:${f.namespace}`, label: f.namespace })
  if (f.namespaceExact !== undefined) opts.splice(1, 0, { value: `e:${f.namespaceExact}`, label: t('{name} only', { name: f.namespaceExact }), hint: t('not its children') })
  return opts
})

function onNamespace(v: string) {
  if (v === '') apply({ namespace: undefined, namespaceExact: undefined })
  else if (v.startsWith('e:')) apply({ namespace: undefined, namespaceExact: v.slice(2) })
  else apply({ namespace: v.slice(2), namespaceExact: undefined })
}

// ---- the other fields: one list each, "" means all ----
type Field = 'actor' | 'owner' | 'provider' | 'model' | 'tier' | 'status'

/** The status value as a person reads it. Only "rejected" has a different word; the rest read as they are. */
const STATUS_LABEL: Record<string, string> = { rejected: 'blocked' }
const statusLabel = (s: string) => STATUS_LABEL[s] ?? s

const options = computed<Record<Field, GwOption[]>>(() => {
  const f = filters.value
  const v = values.value
  return {
    actor: [{ value: '', label: t('All callers') }, ...withCurrent(v.actors, f.actor).map((a) => ({ value: a, label: name(a) }))],
    owner: [{ value: '', label: t('All owners') }, ...withCurrent(v.owners, f.owner).map((a) => ({ value: a, label: name(a) }))],
    provider: [{ value: '', label: t('All providers') }, ...withCurrent(v.providers, f.provider).map((p) => ({ value: p, label: p }))],
    model: [{ value: '', label: t('All models') }, ...withCurrent(v.models, f.model).map((m) => ({ value: m, label: m }))],
    tier: [{ value: '', label: t('All model choices') }, ...withCurrent([...TIERS], f.tier).map((tier) => ({ value: tier, label: tierName(tier) }))],
    status: [{ value: '', label: t('Any status') }, ...STATUSES.map((s) => ({ value: s, label: statusLabel(s) }))],
  }
})

function setField(field: Field, v: string) {
  apply({ [field]: v === '' ? undefined : v })
}
function onActor(v: string) { setField('actor', v) }
function onOwner(v: string) { setField('owner', v) }
function onProvider(v: string) { setField('provider', v) }
function onModel(v: string) { setField('model', v) }
function onTier(v: string) { setField('tier', v) }
function onStatus(v: string) { setField('status', v) }

// ---- chips: every filter that is set. The ones the wide bar already shows are hidden there. ----
interface Chip { key: string; label: string; inBar: boolean; clear: Partial<Filters> }
const chips = computed<Chip[]>(() => {
  const f = filters.value
  const out: Chip[] = []
  if (f.namespace !== undefined) out.push({ key: 'namespace', label: t('App {value}', { value: f.namespace }), inBar: true, clear: { namespace: undefined } })
  if (f.namespaceExact !== undefined) out.push({ key: 'namespace_exact', label: t('App {value} only', { value: f.namespaceExact }), inBar: true, clear: { namespaceExact: undefined } })
  if (f.actor !== undefined) out.push({ key: 'actor', label: t('Caller {value}', { value: name(f.actor) }), inBar: true, clear: { actor: undefined } })
  if (f.model !== undefined) out.push({ key: 'model', label: t('Model {value}', { value: f.model }), inBar: true, clear: { model: undefined } })
  if (f.owner !== undefined) out.push({ key: 'owner', label: t('Owner {value}', { value: name(f.owner) }), inBar: false, clear: { owner: undefined } })
  if (f.provider !== undefined) out.push({ key: 'provider', label: t('Provider {value}', { value: f.provider }), inBar: false, clear: { provider: undefined } })
  if (f.tier !== undefined) out.push({ key: 'tier', label: t('Model choice {value}', { value: tierName(f.tier) }), inBar: false, clear: { tier: undefined } })
  if (f.status !== undefined) out.push({ key: 'status', label: t('Status {value}', { value: statusLabel(f.status) }), inBar: false, clear: { status: undefined } })
  return out
})
const hiddenCount = computed(() => chips.value.filter((c) => !c.inBar).length)

function onChipRemove(chip: Chip) {
  apply(chip.clear)
}

function onClearAll() {
  const f = filters.value
  apply({
    namespace: undefined, namespaceExact: undefined, actor: undefined, owner: undefined, provider: undefined,
    model: undefined, tier: undefined, status: undefined, range: f.range, from: f.from, to: f.to,
  })
}

function onOpenPanel() {
  panelOpen.value = true
}

function onClosePanel() {
  panelOpen.value = false
  dateError.value = null
}
</script>

<template>
  <div class="gw-filters" role="group" :aria-label="t('Filters')">
    <div class="bar">
      <div class="slot range"><GwSelect :model-value="filters.range" :options="rangeOptions" :aria-label="t('Time range')" @update:model-value="onRange" /></div>
      <div class="slot wide-only namespace"><GwSelect :model-value="namespaceValue" :options="namespaceOptions" :aria-label="t('App')" @update:model-value="onNamespace" /></div>
      <div class="slot wide-only actor"><GwSelect :model-value="filters.actor ?? ''" :options="options.actor" :aria-label="t('Caller')" @update:model-value="onActor" /></div>
      <div class="slot wide-only model"><GwSelect :model-value="filters.model ?? ''" :options="options.model" :aria-label="t('Model')" @update:model-value="onModel" /></div>
      <GwButton variant="outline" class="more" aria-haspopup="dialog" @click="onOpenPanel">
        <span class="wide-only">{{ t('All filters') }}</span><span class="phone-only">{{ t('Filters') }}</span>
        <span v-if="hiddenCount" class="count wide-only">{{ hiddenCount }}</span>
        <span v-if="chips.length" class="count phone-only">{{ chips.length }}</span>
      </GwButton>
      <div v-if="$slots.default" class="end"><slot /></div>
    </div>
    <ul v-if="chips.length" class="chips" :aria-label="t('Filters that are set')">
      <li v-for="c in chips" :key="c.key" :class="{ 'in-bar': c.inBar }">
        <button type="button" class="chip" :aria-label="t('Remove filter: {label}', { label: c.label })" @click="onChipRemove(c)">
          {{ c.label }}
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 5l6 6M11 5l-6 6" /></svg>
        </button>
      </li>
    </ul>

    <GwPanel :open="panelOpen" :title="t('Filters')" :description="t('Every change applies at once and is kept in the page address.')" @close="onClosePanel">
      <GwField :label="t('Time range')" v-slot="{ id }">
        <GwSelect :id="id" :model-value="filters.range" :options="rangeOptions" @update:model-value="onRange" />
      </GwField>
      <div class="dates">
        <GwField :label="t('First day')" v-slot="{ id }">
          <input :id="id" class="input" type="date" name="from" :value="fromDate" @change="onDates" />
        </GwField>
        <GwField :label="t('Last day')" :error="dateError" v-slot="{ id, describedBy, invalid }">
          <input :id="id" class="input" type="date" name="to" :value="toDate" :aria-describedby="describedBy" :aria-invalid="invalid" @change="onDates" />
        </GwField>
      </div>
      <GwField :label="t('App')" :hint="t('A name ending in .* covers every app under it.')" v-slot="{ id, describedBy }">
        <GwSelect :id="id" :model-value="namespaceValue" :options="namespaceOptions" :aria-describedby="describedBy" @update:model-value="onNamespace" />
      </GwField>
      <GwField :label="t('Caller')" :hint="t('A person or an app\'s access key.')" v-slot="{ id, describedBy }">
        <GwSelect :id="id" :model-value="filters.actor ?? ''" :options="options.actor" :aria-describedby="describedBy" @update:model-value="onActor" />
      </GwField>
      <GwField :label="t('Owner')" :hint="t('A person\'s own calls and their agents\' calls.')" v-slot="{ id, describedBy }">
        <GwSelect :id="id" :model-value="filters.owner ?? ''" :options="options.owner" :aria-describedby="describedBy" @update:model-value="onOwner" />
      </GwField>
      <GwField :label="t('Provider')" v-slot="{ id }">
        <GwSelect :id="id" :model-value="filters.provider ?? ''" :options="options.provider" @update:model-value="onProvider" />
      </GwField>
      <GwField :label="t('Model')" v-slot="{ id }">
        <GwSelect :id="id" :model-value="filters.model ?? ''" :options="options.model" @update:model-value="onModel" />
      </GwField>
      <GwField :label="t('Model choice')" v-slot="{ id }">
        <GwSelect :id="id" :model-value="filters.tier ?? ''" :options="options.tier" @update:model-value="onTier" />
      </GwField>
      <GwField :label="t('Status')" v-slot="{ id }">
        <GwSelect :id="id" :model-value="filters.status ?? ''" :options="options.status" @update:model-value="onStatus" />
      </GwField>
      <template #footer>
        <GwButton variant="ghost" @click="onClearAll">{{ t('Clear filters') }}</GwButton>
        <GwButton variant="primary" @click="onClosePanel">{{ t('Done') }}</GwButton>
      </template>
    </GwPanel>
  </div>
</template>

<style scoped>
.gw-filters { display: grid; gap: 8px; }
.bar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.bar > * { flex: none; }
.range { min-width: 180px; max-width: 320px; }
.namespace { width: 200px; }
.actor { width: 180px; }
.model { width: 240px; }
.more { height: var(--control-height); }
.end { margin-left: auto; }
.end :deep(button) { white-space: nowrap; }
.count { display: inline-grid; place-items: center; min-width: 20px; height: 20px; padding: 0 6px; border-radius: var(--radius-chip); background: var(--raised); font-size: var(--fs-small); font-variant-numeric: tabular-nums; }
.phone-only { display: none; }
.chips { display: flex; flex-wrap: wrap; gap: 8px; }
.chips li.in-bar { display: none; }
.chip { display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 8px 0 10px; border: 1px solid var(--control); border-radius: var(--radius-chip); background: var(--surface); color: var(--text); font-size: var(--fs-small); cursor: pointer; white-space: nowrap; }
.chip:hover { background: var(--raised); }
.chip svg { width: 12px; height: 12px; fill: none; stroke: var(--muted); stroke-width: 1.5; stroke-linecap: round; }
.dates { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
@media (max-width: 860px) {
  .wide-only { display: none; }
  .phone-only { display: inline; }
  .count.phone-only { display: inline-grid; }
  .chips li.in-bar { display: list-item; }
  .range { flex: 1; width: auto; }
}
@media (max-width: 640px) {
  .end { flex-basis: 100%; margin-left: 0; }
  /* 36px chips with a 44px touch area: the extra 4px above and below fits in the 8px row gap */
  .chip { position: relative; height: 36px; }
  .chip::before { content: ""; position: absolute; inset: -4px 0; }
}
</style>
