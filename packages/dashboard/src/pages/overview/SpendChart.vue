<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { money, shortDate } from '../../format'
import { t } from '../../i18n'
import { appLabel, type Overview } from '../../reports'

// Spend over time by app: one line per app, all from the same zero line, so two
// apps can be compared on any day and a rising one stands out. (Stacked bars made every part
// but the bottom one start at a different height, which is hard to read.)
// Each app has its own colour and its name in the key: the top 8 by spend, then
// "N more apps" when there are more than 8, then "No app" for calls that carry none.
// The same data can be drawn as bars instead: one bar per app per day, side by side, every
// bar from zero. Lines suit a long range, bars suit a short one where single days matter.
// The chosen app is drawn thicker (or at full strength, as bars) and the others fainter. Pointing at the chart lists every
// app's spend for that day, largest first, so the chart does not depend on telling hues apart.
const props = defineProps<{
  series: Overview['series']
  from: number
  to: number
  /** The app drawn thicker. */
  selected: string | null
  /** Apps by spend, largest first. An app keeps its colour while the list keeps its order. */
  order: string[]
  /** How many apps the gateway folded into "other". */
  moreCount: number
  shape: 'lines' | 'bars'
}>()

/** The gateway's series key for calls with no app (reports.ts NO_NAMESPACE). */
const NO_NAMESPACE = ''
/** Eight colours for eight named apps (reports.ts SERIES_NAMESPACES), in tokens --cat-1 to --cat-8. */
const COLOURS = 8
const HOUR_MS = 3_600_000
const DAY_MS = 86_400_000
/** The gateway charts by hour up to two days, by day after that (reports.ts HOURLY_MAX_SPAN_MS). */
const HOURLY_MAX_SPAN_MS = 2 * DAY_MS
const HEIGHT = 280
const PAD_LEFT = 44
const PAD_RIGHT = 10
const PAD_TOP = 10
const PAD_BOTTOM = 24
/** A round top for the axis: the first of these steps, times a power of ten, at or above the largest value. */
const TOP_STEPS = [1, 1.5, 2, 3, 4, 5, 6, 8, 10]

const root = ref<HTMLElement | null>(null)
const width = ref(720)
const hover = ref<number | null>(null)
/** Set on the first point at the chart: the hint under it has done its job and stays away (C5). */
const pointed = ref(false)
let observer: ResizeObserver | null = null

onMounted(() => {
  if (!root.value) return
  width.value = root.value.clientWidth || 720
  if ('ResizeObserver' in window) {
    observer = new ResizeObserver(() => { if (root.value) width.value = root.value.clientWidth })
    observer.observe(root.value)
  }
})
onBeforeUnmount(() => observer?.disconnect())

const size = computed(() => (props.to - props.from <= HOURLY_MAX_SPAN_MS ? HOUR_MS : DAY_MS))
const buckets = computed<number[]>(() => {
  const s = size.value
  const out: number[] = []
  for (let b = Math.floor(props.from / s) * s; b < props.to; b += s) out.push(b)
  return out
})

interface Line { key: string; name: string; colour: string; values: number[] }
const lines = computed<Line[]>(() => {
  const by = new Map<string, Map<number, number>>()
  for (const p of props.series) {
    const m = by.get(p.namespace) ?? new Map<number, number>()
    m.set(p.bucket, (m.get(p.bucket) ?? 0) + p.spend)
    by.set(p.namespace, m)
  }
  const line = (key: string, name: string, colour: string): Line => ({ key, name, colour, values: buckets.value.map((b) => by.get(key)?.get(b) ?? 0) })
  const out = props.order.filter((n) => by.has(n)).slice(0, COLOURS).map((n) => line(n, appLabel(n), `var(--cat-${props.order.indexOf(n) % COLOURS + 1})`))
  if (by.has('other')) out.push(line('other', props.moreCount === 1 ? t('{n} more app', { n: props.moreCount }) : t('{n} more apps', { n: props.moreCount }), 'var(--chart-2)'))
  if (by.has(NO_NAMESPACE)) out.push(line(NO_NAMESPACE, t('No app'), 'var(--chart-muted)'))
  return out
})

const top = computed(() => {
  const max = Math.max(0, ...lines.value.flatMap((l) => l.values))
  if (max === 0) return 1
  const pow = 10 ** Math.floor(Math.log10(max))
  return TOP_STEPS.map((m) => m * pow).find((v) => v >= max)!
})
const innerW = computed(() => Math.max(1, width.value - PAD_LEFT - PAD_RIGHT))
const innerH = HEIGHT - PAD_TOP - PAD_BOTTOM
/** The width one day (or hour) takes when drawn as bars. */
const slot = computed(() => innerW.value / Math.max(1, buckets.value.length))
/** A point's x: spread edge to edge for lines, the middle of its slot for bars. */
const x = (i: number) => (props.shape === 'bars'
  ? PAD_LEFT + (i + 0.5) * slot.value
  : PAD_LEFT + (buckets.value.length > 1 ? (i / (buckets.value.length - 1)) * innerW.value : innerW.value / 2))
/** A day's bars fill this share of its slot. The rest is the gap to the next day. */
const GROUP_SHARE = 0.8
const barW = computed(() => Math.max(1, (slot.value * GROUP_SHARE) / Math.max(1, lines.value.length)))
interface BarRect { key: string; x: number; y: number; h: number; colour: string; dim: boolean }
const barRects = computed<BarRect[]>(() => {
  const out: BarRect[] = []
  lines.value.forEach((l, n) => l.values.forEach((v, i) => {
    if (v <= 0) return
    out.push({
      key: `${l.key}/${i}`, x: PAD_LEFT + i * slot.value + slot.value * (1 - GROUP_SHARE) / 2 + n * barW.value,
      y: y(v), h: y(0) - y(v), colour: l.colour, dim: props.selected !== null && l.key !== props.selected,
    })
  }))
  return out
})
const y = (v: number) => PAD_TOP + innerH - (v / top.value) * innerH
const path = (l: Line) => l.values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join('')

/** The chosen line is drawn last, so it sits on top of the others. */
const drawn = computed(() => [...lines.value].sort((a, b) => Number(a.key === props.selected) - Number(b.key === props.selected)))
const ticks = computed(() => [0, 0.5, 1].map((f) => ({ y: y(top.value * f), label: money(top.value * f) })))

function label(at: number): string {
  if (size.value === HOUR_MS) return new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
  return shortDate(at, { utc: true })
}

/** About one x label per 110px, always the first and the last. */
const xLabels = computed(() => {
  const n = buckets.value.length
  if (n === 0) return []
  const want = Math.max(2, Math.floor(innerW.value / 110))
  const step = Math.max(1, Math.round((n - 1) / (want - 1)))
  const out: { x: number; text: string; anchor: 'start' | 'middle' | 'end' }[] = []
  for (let i = 0; i < n; i += step) out.push({ x: x(i), text: label(buckets.value[i]!), anchor: i === 0 ? 'start' : 'middle' })
  if (out[out.length - 1]!.x < x(n - 1) - 60) out.push({ x: x(n - 1), text: label(buckets.value[n - 1]!), anchor: 'end' })
  return out
})

/** The key under the chart. While pointing at the chart, each entry carries that day's spend, largest first. */
const keyRows = computed(() => {
  const i = hover.value
  const rows = lines.value.map((l) => ({ key: l.key, name: l.name, colour: l.colour, value: i === null ? null : l.values[i] ?? 0 }))
  return i === null ? rows : rows.sort((a, b) => (b.value ?? 0) - (a.value ?? 0))
})
const hoverX = computed(() => (hover.value === null ? null : x(hover.value)))
const hoverWhen = computed(() => (hover.value === null ? null : label(buckets.value[hover.value]!)))

function onMove(e: MouseEvent) {
  const box = (e.currentTarget as SVGElement).getBoundingClientRect()
  const ratio = (e.clientX - box.left - PAD_LEFT) / innerW.value
  const n = buckets.value.length
  const i = props.shape === 'bars' ? Math.floor(ratio * n) : Math.round(ratio * (n - 1))
  hover.value = Math.min(n - 1, Math.max(0, i))
  pointed.value = true
}

function onLeave() {
  hover.value = null
}

const ariaLabel = computed(() => {
  const totals = lines.value.map((l) => `${l.name} ${money(l.values.reduce((a, v) => a + v, 0))}`).join(', ')
  return size.value === HOUR_MS ? t('Spend per hour by app. {totals}.', { totals }) : t('Spend per day by app. {totals}.', { totals })
})
</script>

<template>
  <div ref="root" class="spend-chart">
    <svg :viewBox="`0 0 ${width} ${HEIGHT}`" :width="width" :height="HEIGHT" role="img" :aria-label="ariaLabel" @mousemove="onMove" @mouseleave="onLeave">
      <g class="grid">
        <line v-for="tick in ticks" :key="tick.label" :x1="PAD_LEFT" :x2="width - PAD_RIGHT" :y1="tick.y" :y2="tick.y" />
      </g>
      <g class="axis">
        <text v-for="tick in ticks" :key="tick.label" :x="PAD_LEFT - 8" :y="tick.y + 4" text-anchor="end">{{ tick.label }}</text>
        <text v-for="l in xLabels" :key="l.x" :x="l.x" :y="HEIGHT - 6" :text-anchor="l.anchor">{{ l.text }}</text>
      </g>
      <template v-if="shape === 'bars'">
        <rect v-if="hoverX !== null" class="band" :x="hoverX - slot / 2" :y="PAD_TOP" :width="slot" :height="HEIGHT - PAD_TOP - PAD_BOTTOM" />
        <rect v-for="b in barRects" :key="b.key" class="bar" :class="{ dim: b.dim }" :x="b.x" :y="b.y" :width="Math.max(1, barW - (barW > 3 ? 1 : 0))" :height="b.h" :fill="b.colour" />
      </template>
      <template v-else>
        <path v-for="l in drawn" :key="l.key" class="line" :class="{ chosen: l.key === selected, dim: selected !== null && l.key !== selected }" :d="path(l)" :stroke="l.colour" />
        <line v-if="hoverX !== null" class="cursor" :x1="hoverX" :x2="hoverX" :y1="PAD_TOP" :y2="HEIGHT - PAD_BOTTOM" />
      </template>
    </svg>
    <p class="when" aria-hidden="true">
      <template v-if="hoverWhen">{{ hoverWhen }}</template>
      <span v-else-if="!pointed" class="hint">{{ size === HOUR_MS ? t('Point at the chart to read one hour.') : t('Point at the chart to read one day.') }}</span>
    </p>
    <ul v-if="keyRows.length" class="legend" :aria-label="t('Key')">
      <li v-for="r in keyRows" :key="r.key" :class="{ chosen: r.key === selected }">
        <span class="key" aria-hidden="true" :style="{ background: r.colour }" />{{ r.name }}
        <span v-if="r.value !== null" class="num value">{{ money(r.value) }}</span>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.spend-chart { min-width: 0; }
svg { display: block; width: 100%; overflow: visible; }
.grid line { stroke: var(--grid-line); stroke-width: 1; }
.axis text { fill: var(--faint); font-size: 11px; font-family: var(--font-mono); }
/* opacity only: every line transitions together (same press, same reaction), never staggered.
   stroke-width on .chosen stays instant — an SVG presentation attribute, not transform/opacity. */
.line { fill: none; stroke-width: 1.5; stroke-linejoin: round; stroke-linecap: round; transition: opacity 180ms var(--ease-out); }
.line.chosen { stroke-width: 2.5; }
.line.dim { opacity: 0.55; }
/* bars fade less than lines: a faint bar loses its colour, and the colour is how a bar is named */
.bar.dim { opacity: 0.8; }
.band { fill: var(--raised); }
.cursor { stroke: var(--border-strong); stroke-width: 1; }
/* a touch screen has no pointer to hover with: the line keeps its height, the hint is not shown */
@media (hover: none), (max-width: 640px) { .hint { visibility: hidden; } }
.when { min-height: 20px; margin-top: 6px; color: var(--muted); font-size: var(--fs-small); font-family: var(--font-mono); }
.legend { display: flex; flex-wrap: wrap; gap: 8px 22px; margin-top: 8px; color: var(--text); font-size: var(--fs-body); }
.legend li { display: inline-flex; align-items: center; gap: 8px; }
.legend li.chosen { font-weight: 600; }
.legend .value { color: var(--text); }
/* a 14px square: large enough to tell two colours apart at a glance */
.key { width: 14px; height: 14px; flex: none; border-radius: var(--radius-chip); }
</style>
