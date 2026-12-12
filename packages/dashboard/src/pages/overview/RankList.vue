<script setup lang="ts">
import { computed, ref } from 'vue'
import GwProviderIcon from '../../components/GwProviderIcon.vue'
import { count, money, plural } from '../../format'
import { t } from '../../i18n'

// One ranked list of the overview: apps, who called or models, by spend or by calls (card .03-.05,
// A/DIRECTION.md §8). Each row: the name, the ranked figure on the right with the other figure under
// it, and a thick+thin meter under the name (§8 "Meters"): the thick 10px bar is this row's share of
// the list's top row by the sort metric; the thin 2px bar under it is the row's share of the *other*
// figure's top (spend share vs. calls share — two related ratios in one glance, never a fabricated
// "previous period per row", which the gateway does not send per app/caller/model). Exactly the top
// row gets `.lead` on its thick bar. A list of apps can be chosen from: each row's square is its
// colour in the chart by app, and the chosen row is the one that chart draws thicker.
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
  /** This card's index mark (".03", ".04", ".05"), placed inline after "All N" so it never floats
   * over that control (BUILD.md's fix to A/mockup.html §8). */
  index?: string
}>(), { titleHint: undefined, note: undefined, loading: false, selected: null, selectable: false, icons: false, index: undefined })

const emit = defineEmits<{ select: [key: string] }>()

/** Rows shown before "Show all". Four keep the next row of blocks on a 1440×900 screen. */
const FIRST_ROWS = 4
const expanded = ref(false)

const sorted = computed(() => [...props.rows].sort((a, b) => b[props.by] - a[props.by] || a.label.localeCompare(b.label)))
const shown = computed(() => (expanded.value ? sorted.value : sorted.value.slice(0, FIRST_ROWS)))
const other = computed<'spend' | 'calls'>(() => (props.by === 'spend' ? 'calls' : 'spend'))
const top = computed(() => Math.max(0, ...props.rows.map((r) => r[props.by])))
const otherTop = computed(() => Math.max(0, ...props.rows.map((r) => r[other.value])))

function share(r: RankRow, by: 'spend' | 'calls', of: number): string {
  return of > 0 ? `${(r[by] / of) * 100}%` : '0%'
}

function mainFigure(r: RankRow): string {
  return props.by === 'spend' ? money(r.spend) : count(r.calls)
}

function otherFigure(r: RankRow): string {
  return other.value === 'spend' ? money(r.spend) : plural(r.calls, 'call')
}

function onRow(r: RankRow) {
  if (props.selectable) emit('select', r.key)
}

function onToggle() {
  expanded.value = !expanded.value
}
</script>

<template>
  <section class="card rank" :aria-busy="loading || undefined">
    <header class="card-head">
      <h2 class="card-title" :title="titleHint">{{ title }}</h2>
      <span class="head-right">
        <button v-if="!loading && rows.length > FIRST_ROWS" type="button" class="card-link" :aria-expanded="expanded" @click="onToggle">
          {{ expanded ? t('Top {n}', { n: FIRST_ROWS }) : t('All {n}', { n: rows.length }) }}
        </button>
        <span v-if="index" class="card-index inline">{{ index }}</span>
      </span>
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
            <span class="meter" aria-hidden="true">
              <!-- .meter-thick/.meter-thin as divs: app.css gives them an explicit height, which a
                   bare inline span ignores (and collapses to nothing) without display:block. The
                   fill inside stays a <span>: app.css's rule is the child combinator ".meter-thick >
                   span", matched by element type, not by a class. -->
              <div class="meter-thick" :class="{ lead: r[by] === top && top > 0 }"><span :style="{ width: share(r, by, top) }" /></div>
              <div class="meter-thin"><span :style="{ width: share(r, other, otherTop) }" /></div>
            </span>
          </span>
          <span class="figures num">
            <span class="main">{{ mainFigure(r) }}</span>
            <span class="other">{{ otherFigure(r) }}</span>
          </span>
        </component>
      </li>
    </ol>
    <p v-if="note && !loading" class="note">{{ note }}</p>
  </section>
</template>

<style scoped>
.rank { display: flex; flex-direction: column; }
.head-right { display: flex; align-items: center; gap: 12px; }
/* inline, after "All N": an absolute mark here would sit on top of that control (BUILD.md's fix to
   A/mockup.html §8). Scoped to this component, since app.css's .card-index is defined for the
   default (absolute) placement other cards use. */
.card-index.inline { position: static; top: auto; right: auto; }
.note { padding-top: 12px; color: var(--muted); font-size: 12px; }
.rows { display: grid; }
li + li .item { border-top: 1px solid var(--rule); }
.item { display: flex; align-items: flex-start; gap: 16px; width: 100%; min-height: 52px; padding: 8px 0; border: 0; background: none; color: inherit; font: inherit; text-align: left; }
button.item { cursor: pointer; }
button.item:hover .label { text-decoration: underline; text-underline-offset: 3px; }
.name { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: center; column-gap: 8px; row-gap: 6px; flex: 1; min-width: 0; }
.label { grid-column: 2; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.lead-icon { margin-right: 8px; }
.swatch { grid-column: 1; width: 10px; height: 10px; border-radius: 3px; background: var(--chart-muted); }
.chosen .swatch { outline: 1px solid var(--text); outline-offset: 2px; }
.chosen .label { font-weight: 600; }
.sub { grid-column: 2; margin-top: -4px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--muted); font-size: 12px; line-height: 16px; }
/* margin-top: app.css only carries .meter-thick/.meter-thin (the two bars); the wrapper's own
   spacing is this component's to set. */
.meter { grid-column: 1 / -1; margin-top: 8px; }
.name:not(:has(.swatch)) .label, .name:not(:has(.swatch)) .sub, .name:not(:has(.swatch)) .meter { grid-column: 1 / -1; }
.figures { display: grid; justify-items: end; flex: none; line-height: 18px; }
.main { font-weight: 600; }
.other { color: var(--muted); font-size: 12px; }
.row { display: flex; justify-content: space-between; min-height: 52px; }
.name-bar { width: 50%; height: 14px; }
.num-bar { width: 56px; height: 14px; }
</style>
