<script setup lang="ts">
import { computed, ref } from 'vue'
import GwProviderIcon from '../../components/GwProviderIcon.vue'
import { count, money, plural } from '../../format'
import { t } from '../../i18n'

// One ranked list of the overview: apps, who called or models, by spend or by calls.
// Each row: the name, the ranked figure on the right with the other figure under it, and a 3px bar
// on a hairline track under the name, as long as its share of the top row (grey, the top row in
// ink). A row may carry a second line under its name. A list of
// apps can be chosen from: each row's square is its colour in the chart by app, and the
// chosen row is the one that chart draws thicker.
export interface RankRow {
  key: string; label: string; spend: number; calls: number
  /** Its colour in the chart, as a CSS value. */ colour?: string
  /** A second line under the name, such as "Ana's automated app". */ sub?: string
}

const props = withDefaults(defineProps<{
  title: string
  /** A first-use explanation shown as a native tooltip on the title, for a word this list does not define elsewhere. */
  titleHint?: string
  /** One short line under the list, for a row that needs explaining. */
  note?: string
  rows: RankRow[]
  by: 'spend' | 'calls'
  loading?: boolean
  /** Set for the namespace list: the row drawn in the chart's hue. */
  selected?: string | null
  selectable?: boolean
  /** Set for the model list: each row starts with its provider's mark. */
  icons?: boolean
}>(), { titleHint: undefined, note: undefined, loading: false, selected: null, selectable: false, icons: false })

const emit = defineEmits<{ select: [key: string] }>()

/** Rows shown before "Show all". Four keep the next row of blocks on a 1440×900 screen. */
const FIRST_ROWS = 4
const expanded = ref(false)

const sorted = computed(() => [...props.rows].sort((a, b) => b[props.by] - a[props.by] || a.label.localeCompare(b.label)))
const shown = computed(() => (expanded.value ? sorted.value : sorted.value.slice(0, FIRST_ROWS)))
const top = computed(() => Math.max(0, ...props.rows.map((r) => r[props.by])))

function share(r: RankRow): string {
  return top.value > 0 ? `${(r[props.by] / top.value) * 100}%` : '0%'
}

function main(r: RankRow): string {
  return props.by === 'spend' ? money(r.spend) : count(r.calls)
}

function other(r: RankRow): string {
  return props.by === 'spend' ? plural(r.calls, 'call') : money(r.spend)
}

function onRow(r: RankRow) {
  if (props.selectable) emit('select', r.key)
}

function onToggle() {
  expanded.value = !expanded.value
}
</script>

<template>
  <section class="panel rank" :aria-busy="loading || undefined">
    <header>
      <h2 :title="titleHint">{{ title }}</h2>
      <button v-if="!loading && rows.length > FIRST_ROWS" type="button" class="card-link" :aria-expanded="expanded" @click="onToggle">
        {{ expanded ? t('Top {n}', { n: FIRST_ROWS }) : t('All {n}', { n: rows.length }) }}
      </button>
    </header>
    <ol v-if="loading" class="rows">
      <li v-for="i in FIRST_ROWS" :key="i" class="row"><span class="skeleton name-bar" /><span class="skeleton num-bar" /></li>
    </ol>
    <p v-else-if="rows.length === 0" class="empty">{{ t('No calls in this range.') }}</p>
    <ol v-else class="rows">
      <li v-for="r in shown" :key="r.key">
        <component
          :is="selectable ? 'button' : 'div'"
          :type="selectable ? 'button' : undefined"
          class="item"
          :class="{ chosen: selectable && r.key === selected }"
          :aria-pressed="selectable ? r.key === selected : undefined"
          :title="selectable ? t('Make {name} the thick line in the chart by app', { name: r.label }) : undefined"
          @click="onRow(r)"
        >
          <span class="name">
            <span v-if="selectable" class="swatch" aria-hidden="true" :style="r.colour ? { background: r.colour } : undefined" />
            <span class="label" :title="r.label"><GwProviderIcon v-if="icons" :name="r.key" class="lead-icon" />{{ r.label }}</span>
            <span v-if="r.sub" class="sub">{{ r.sub }}</span>
            <span class="track" aria-hidden="true"><span class="fill" :class="{ lead: r[by] === top && top > 0 }" :style="{ width: share(r) }" /></span>
          </span>
          <span class="figures num">
            <span class="main">{{ main(r) }}</span>
            <span class="other">{{ other(r) }}</span>
          </span>
        </component>
      </li>
    </ol>
    <p v-if="note && !loading" class="note">{{ note }}</p>
  </section>
</template>

<style scoped>
.rank { display: flex; flex-direction: column; }
.note { padding-top: 12px; color: var(--muted); font-size: var(--fs-small); }
.rows { display: grid; }
li + li .item { border-top: 1px solid var(--rule); }
.item { display: flex; align-items: center; gap: 16px; width: 100%; min-height: 48px; padding: 6px 0; border: 0; background: none; color: inherit; font: inherit; text-align: left; }
button.item { cursor: pointer; }
button.item:hover .label { text-decoration: underline; text-underline-offset: 3px; }
.name { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: center; column-gap: 8px; row-gap: 6px; flex: 1; min-width: 0; }
.label { grid-column: 2; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.lead-icon { margin-right: 8px; }
.swatch { grid-column: 1; width: 10px; height: 10px; border-radius: 3px; background: var(--chart-muted); }
.chosen .swatch { outline: 1px solid var(--text); outline-offset: 2px; }
.chosen .label { font-weight: 500; }
.sub { grid-column: 2; margin-top: -4px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--muted); font-size: var(--fs-small); line-height: 16px; }
/* a thick fill on a full-width hairline, so each share reads against the whole (r1-visual D4a) */
.track { grid-column: 1 / -1; height: 3px; background: linear-gradient(var(--border), var(--border)) center / 100% 1px no-repeat; }
.name:not(:has(.swatch)) .label, .name:not(:has(.swatch)) .sub, .name:not(:has(.swatch)) .track { grid-column: 1 / -1; }
.fill { display: block; height: 3px; background: var(--chart-muted); }
.fill.lead { background: var(--text); }
.figures { display: grid; justify-items: end; flex: none; line-height: 18px; }
.main { font-weight: 500; }
.other { color: var(--muted); font-size: var(--fs-small); }
.panel > header { margin-bottom: 12px; }
.row { display: flex; justify-content: space-between; min-height: 48px; }
.name-bar { width: 50%; height: 14px; }
.num-bar { width: 56px; height: 14px; }
</style>
