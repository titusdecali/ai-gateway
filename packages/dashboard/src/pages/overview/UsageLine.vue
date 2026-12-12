<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import type { LinePoint } from '../../compare'
import { count, money, shortDate } from '../../format'
import { t } from '../../i18n'

// Usage over time as a line: this range in the accent, the range before it as a dashed grey line
// on the same axis ("vs previous"). The line stops at the present, and its last point is marked
// when the page is updating live. The y axis starts at 0 and its three steps are labelled, so a
// height on the chart is a readable amount. Pointing at the chart reads one bucket's two values.
const props = defineProps<{
  points: LinePoint[]
  metric: 'spend' | 'calls'
  /** Draw the previous range. */
  compare: boolean
  /** The range ends now and the page refreshes itself. */
  live: boolean
  hourly: boolean
}>()

const HEIGHT = 280
const PAD_LEFT = 44
const PAD_RIGHT = 10
const PAD_TOP = 10
const PAD_BOTTOM = 24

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

const fmt = (v: number) => (props.metric === 'spend' ? money(v) : count(v))

/** A round top for the axis: the first of these steps, times a power of ten, at or above the largest value. */
const TOP_STEPS = [1, 1.5, 2, 3, 4, 5, 6, 8, 10]
const top = computed(() => {
  const values = props.points.flatMap((p) => [p.now ?? 0, props.compare ? p.before ?? 0 : 0])
  const max = Math.max(0, ...values)
  if (max === 0) return props.metric === 'spend' ? 1 : 10
  const pow = 10 ** Math.floor(Math.log10(max))
  return TOP_STEPS.map((m) => m * pow).find((v) => v >= max)!
})

const innerW = computed(() => Math.max(1, width.value - PAD_LEFT - PAD_RIGHT))
const innerH = HEIGHT - PAD_TOP - PAD_BOTTOM
const x = (i: number) => PAD_LEFT + (props.points.length > 1 ? (i / (props.points.length - 1)) * innerW.value : innerW.value / 2)
const y = (v: number) => PAD_TOP + innerH - (v / top.value) * innerH

function path(key: 'now' | 'before'): string {
  let d = ''
  props.points.forEach((p, i) => {
    const v = p[key]
    if (v === null) return
    d += `${d ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`
  })
  return d
}

const nowPath = computed(() => path('now'))
const beforePath = computed(() => path('before'))
const last = computed(() => {
  for (let i = props.points.length - 1; i >= 0; i--) {
    const v = props.points[i]!.now
    if (v !== null) return { cx: x(i), cy: y(v) }
  }
  return null
})

const ticks = computed(() => [0, 0.5, 1].map((f) => ({ y: y(top.value * f), label: fmt(top.value * f) })))

function label(at: number): string {
  const d = new Date(at)
  if (props.hourly) return `${String(d.getHours()).padStart(2, '0')}:00`
  return shortDate(at)
}

/** About one x label per 110px, always the first and the last. */
const xLabels = computed(() => {
  const n = props.points.length
  if (n === 0) return []
  const want = Math.max(2, Math.floor(innerW.value / 110))
  const step = Math.max(1, Math.round((n - 1) / (want - 1)))
  const out: { x: number; text: string; anchor: 'start' | 'middle' | 'end' }[] = []
  for (let i = 0; i < n; i += step) out.push({ x: x(i), text: label(props.points[i]!.at), anchor: i === 0 ? 'start' : 'middle' })
  const lastX = x(n - 1)
  if (out[out.length - 1]!.x < lastX - 60) out.push({ x: lastX, text: label(props.points[n - 1]!.at), anchor: 'end' })
  return out
})

const hovered = computed(() => {
  if (hover.value === null) return null
  const p = props.points[hover.value]
  if (!p) return null
  return { x: x(hover.value), p, when: label(p.at), now: p.now === null ? null : fmt(p.now), before: p.before === null ? null : fmt(p.before) }
})

function onMove(e: MouseEvent) {
  const box = (e.currentTarget as SVGElement).getBoundingClientRect()
  const ratio = (e.clientX - box.left - PAD_LEFT) / innerW.value
  hover.value = Math.min(props.points.length - 1, Math.max(0, Math.round(ratio * (props.points.length - 1))))
  pointed.value = true
}

function onLeave() {
  hover.value = null
}

const summary = computed(() => {
  const now = props.points.reduce((a, p) => a + (p.now ?? 0), 0)
  const before = props.points.reduce((a, p) => a + (p.before ?? 0), 0)
  const vars = { now: fmt(now), before: fmt(before) }
  if (props.metric === 'spend') {
    return props.compare ? t('Spend over time: {now} in this range, {before} in the range before it.', vars) : t('Spend over time: {now} in this range.', vars)
  }
  return props.compare ? t('Calls over time: {now} in this range, {before} in the range before it.', vars) : t('Calls over time: {now} in this range.', vars)
})
</script>

<template>
  <div ref="root" class="usage-line">
    <svg :viewBox="`0 0 ${width} ${HEIGHT}`" :width="width" :height="HEIGHT" role="img" :aria-label="summary" @mousemove="onMove" @mouseleave="onLeave">
      <g class="grid">
        <line v-for="t in ticks" :key="t.label" :x1="PAD_LEFT" :x2="width - PAD_RIGHT" :y1="t.y" :y2="t.y" />
      </g>
      <g class="axis">
        <text v-for="t in ticks" :key="t.label" :x="PAD_LEFT - 8" :y="t.y + 4" text-anchor="end">{{ t.label }}</text>
        <text v-for="l in xLabels" :key="l.x" :x="l.x" :y="HEIGHT - 6" :text-anchor="l.anchor">{{ l.text }}</text>
      </g>
      <path v-if="compare && beforePath" class="before" :d="beforePath" />
      <path v-if="nowPath" class="now" :d="nowPath" />
      <g v-if="last">
        <circle v-if="live" class="pulse" :cx="last.cx" :cy="last.cy" r="7" />
        <circle class="dot" :cx="last.cx" :cy="last.cy" r="3" />
      </g>
      <line v-if="hovered" class="cursor" :x1="hovered.x" :x2="hovered.x" :y1="PAD_TOP" :y2="HEIGHT - PAD_BOTTOM" />
    </svg>
    <p v-if="compare" class="legend" aria-hidden="true"><span class="key now-key" />{{ t('This range') }}<span class="key before-key" />{{ t('Previous range') }}</p>
    <p class="readout num" aria-hidden="true">
      <template v-if="hovered">
        <span class="when">{{ hovered.when }}</span>
        <span><span class="key now-key" />{{ hovered.now ?? t('not yet') }}</span>
        <span v-if="compare"><span class="key before-key" />{{ hovered.before }}</span>
      </template>
      <span v-else-if="!pointed" class="hint">{{ hourly ? t('Point at the chart to read one hour.') : t('Point at the chart to read one day.') }}</span>
    </p>
  </div>
</template>

<style scoped>
/* A/DIRECTION.md §9: thin flat axis, straight 2px line in the accent (near-black in light — the
   accent there is a fill under black text, never a stroke, §13), a dashed grey "previous range". */
.usage-line { min-width: 0; }
svg { display: block; width: 100%; overflow: visible; }
.grid line { stroke: var(--grid-line); stroke-width: 1; }
.axis text { fill: var(--faint); font-size: 11px; font-family: var(--font-mono); }
.now { fill: none; stroke: var(--accent); stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; }
:root[data-theme="light"] .now { stroke: var(--selected-fill); }
.before { fill: none; stroke: var(--muted); stroke-width: 1.5; stroke-dasharray: 3 3; }
.dot { fill: var(--accent); stroke: var(--surface); stroke-width: 1.5; }
:root[data-theme="light"] .dot { fill: var(--selected-fill); }
.pulse { fill: var(--accent); opacity: 0.25; transform-box: fill-box; transform-origin: center; animation: usage-pulse 2s var(--ease-out) infinite; }
:root[data-theme="light"] .pulse { fill: var(--selected-fill); }
.cursor { stroke: var(--border-strong); stroke-width: 1; }
/* a legend at rest, so the dashed "previous range" line reads without pointing at the chart */
.legend { display: block; margin-top: 6px; color: var(--muted); font-size: var(--fs-small); }
.readout { display: flex; gap: 16px; min-height: 20px; margin-top: 6px; color: var(--muted); font-size: var(--fs-small); }
.readout .when { color: var(--text); }
/* a touch screen has no pointer to hover with: the line keeps its height, the hint is not shown */
@media (hover: none), (max-width: 640px) { .hint { visibility: hidden; } }
.key { display: inline-block; width: 12px; height: 0; margin-right: 6px; vertical-align: middle; border-top: 2px solid var(--accent); }
:root[data-theme="light"] .key.now-key { border-top-color: var(--selected-fill); }
.before-key { border-top: 1.25px dashed var(--muted); }
.legend .before-key { margin-left: 16px; }
@keyframes usage-pulse { from { transform: scale(0.5); opacity: 0.45; } to { transform: scale(1.6); opacity: 0; } }
@media (prefers-reduced-motion: reduce) { .pulse { animation: none; } }
</style>
