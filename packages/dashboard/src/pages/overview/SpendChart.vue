<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { Charts } from '../../charts'
import { money } from '../../format'
import type { Overview } from '../../reports'

// Spend over time, one bar per day (or per hour for a span of two days or less), stacked by
// namespace: the gateway sends the top 8 and "other". The chosen namespace sits on the baseline in
// the one data hue; the rest of each bar is grey, split by 1px seams. One hue, so the chart reads
// as "this namespace against everything else", and choosing a namespace in the list beside it
// changes which part is blue.
const props = defineProps<{
  series: Overview['series']
  from: number
  to: number
  /** The namespace drawn in the data hue. */
  selected: string | null
}>()

const HOUR_MS = 3_600_000
const DAY_MS = 86_400_000
/** The gateway charts by hour up to two days, by day after that (reports.ts HOURLY_MAX_SPAN_MS). */
const HOURLY_MAX_SPAN_MS = 2 * DAY_MS
const HEIGHT = 200
const PAD_LEFT = 44
const PAD_BOTTOM = 24
const PAD_TOP = 8

const root = ref<HTMLElement | null>(null)
const width = ref(720)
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

interface Bar { bucket: number; selected: number; rest: number; total: number }
const bars = computed<Bar[]>(() => {
  const s = size.value
  const first = Math.floor(props.from / s) * s
  const last = Math.floor((props.to - 1) / s) * s
  const byBucket = new Map<number, Bar>()
  for (let b = first; b <= last; b += s) byBucket.set(b, { bucket: b, selected: 0, rest: 0, total: 0 })
  for (const p of props.series) {
    const bar = byBucket.get(p.bucket)
    if (!bar) continue
    if (p.namespace === props.selected) bar.selected += p.spend
    else bar.rest += p.spend
    bar.total += p.spend
  }
  return [...byBucket.values()]
})

const ticks = computed<number[]>(() => {
  const max = Math.max(0, ...bars.value.map((b) => b.total))
  return max === 0 ? [0, 1] : Charts.ticks(0, max, 4)
})
const top = computed(() => ticks.value[ticks.value.length - 1]!)
const plotW = computed(() => Math.max(120, width.value - PAD_LEFT))
const plotH = HEIGHT - PAD_BOTTOM - PAD_TOP
const step = computed(() => plotW.value / Math.max(1, bars.value.length))
const barW = computed(() => Math.max(2, Math.min(28, step.value * 0.7)))
const y = (v: number) => PAD_TOP + plotH - (v / top.value) * plotH

/** Enough decimals that no two ticks print the same: a step of 0.005 needs three. */
const tickDigits = computed(() => {
  const step = ticks.value.length > 1 ? ticks.value[1]! - ticks.value[0]! : 1
  return Math.min(4, Math.max(0, -Math.floor(Math.log10(step) + 1e-9)))
})

function tickText(v: number): string {
  if (v === 0) return '$0'
  const d = tickDigits.value
  return `$${v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })}`
}

function label(b: number): string {
  if (size.value === HOUR_MS) return new Date(b).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
  return new Date(b).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
}

/** Every k-th label, so at most about one label per 72px. */
const labelled = computed(() => {
  const n = bars.value.length
  const k = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(plotW.value / 72))))
  return new Set(bars.value.map((_, i) => i).filter((i) => (n - 1 - i) % k === 0))
})

function tip(b: Bar): string {
  const when = label(b.bucket)
  const part = props.selected && b.selected > 0 ? `, ${props.selected} ${money(b.selected)}` : ''
  return `${when}: ${money(b.total)}${part}`
}

const ariaLabel = computed(() => {
  const peak = bars.value.reduce((m, b) => (b.total > m.total ? b : m), bars.value[0] ?? { bucket: 0, total: 0 } as Bar)
  return `Spend per ${size.value === HOUR_MS ? 'hour' : 'day'}, ${bars.value.length} bars. Highest ${money(peak.total)} on ${label(peak.bucket)}.`
})
</script>

<template>
  <div ref="root" class="spend-chart">
    <svg :width="width" :height="HEIGHT" role="img" :aria-label="ariaLabel">
      <g class="grid">
        <g v-for="t in ticks" :key="t">
          <line :x1="PAD_LEFT" :x2="width" :y1="y(t)" :y2="y(t)" :class="{ base: t === 0 }" />
          <text :x="PAD_LEFT - 8" :y="y(t)" dy="0.32em" text-anchor="end">{{ tickText(t) }}</text>
        </g>
      </g>
      <g v-for="(b, i) in bars" :key="b.bucket" class="bar">
        <title>{{ tip(b) }}</title>
        <!-- a hit area as tall as the plot, so a thin bar still shows its tooltip -->
        <rect class="hit" :x="PAD_LEFT + i * step" :y="PAD_TOP" :width="step" :height="plotH" />
        <rect v-if="b.selected > 0" class="sel" :x="PAD_LEFT + i * step + (step - barW) / 2" :y="y(b.selected)" :width="barW" :height="y(0) - y(b.selected)" />
        <rect v-if="b.rest > 0" class="rest" :x="PAD_LEFT + i * step + (step - barW) / 2" :y="y(b.total)" :width="barW" :height="Math.max(0, y(b.selected) - y(b.total) - (b.selected > 0 ? 1 : 0))" />
        <text v-if="labelled.has(i)" class="x" :x="PAD_LEFT + i * step + step / 2" :y="HEIGHT - 6" text-anchor="middle">{{ label(b.bucket) }}</text>
      </g>
    </svg>
  </div>
</template>

<style scoped>
.spend-chart { min-width: 0; }
svg { display: block; overflow: visible; font-variant-numeric: tabular-nums; }
.grid line { stroke: var(--grid); stroke-width: 1; }
.grid line.base { stroke: var(--axis-ink); }
text { fill: var(--axis-ink); font-size: var(--fs-small); }
.hit { fill: transparent; }
.sel { fill: var(--data); }
.rest { fill: var(--chart-muted); }
.bar:hover .rest { fill: var(--chart-2); }
</style>
