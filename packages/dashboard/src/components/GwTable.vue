<script setup lang="ts" generic="T extends object">
import type { ApiError } from '../api'
import { DASH } from '../format'
import { t } from '../i18n'
import GwEmpty from './GwEmpty.vue'

// A table with its loading, empty, and error states built in.
// - Numbers: set `numeric` on the column; it is right-aligned in tabular figures.
// - A cell can be replaced with the slot `cell-<key>`, which receives { row, value }.
// - On a phone (under 640px) only the columns with `phone: 'main'` stay (give two). The others move
//   into a grey second line under the first cell, as "label value" pairs, so no field is dropped.
// - `selectable` makes rows clickable and keyboard-reachable; `selectedKey` marks the open row.
//   <GwTable :columns="cols" :rows="calls" row-key="id" :loading="loading" :error="error"
//            empty-text="No calls in this range." @retry="load" />

export interface GwColumn<R = Record<string, unknown>> {
  key: string
  label: string
  numeric?: boolean
  /** 'main' keeps the column on a phone. Default: it moves into the second line. */
  phone?: 'main' | 'sub'
  /** Text for the cell, and for the phone's second line. Default: the value, or a dash. */
  format?: (row: R) => string
  /** A CSS width, such as "40%" or "120px". */
  width?: string
  /** A first-use explanation shown as a native tooltip on the header, for a word this table does not define elsewhere. */
  hint?: string
}

const props = withDefaults(defineProps<{
  columns: GwColumn<T>[]
  rows: T[]
  rowKey?: string
  loading?: boolean
  error?: ApiError | null
  emptyText: string
  /** The table's name for screen readers. */
  caption: string
  selectable?: boolean
  selectedKey?: string | null
  /** Rows of grey bars while loading. */
  loadingRows?: number
  /**
   * Optional: the phone's second line as plain parts, joined with "·", in place of the
   * "label value" pairs. For a table whose values read without their labels.
   */
  phoneSub?: ((row: T) => string[]) | null
}>(), { rowKey: 'id', loading: false, error: null, selectable: false, selectedKey: null, loadingRows: 5, phoneSub: null })

const emit = defineEmits<{ select: [row: T]; retry: [] }>()

function field(row: T, key: string): unknown {
  return (row as Record<string, unknown>)[key]
}

function text(row: T, col: GwColumn<T>): string {
  if (col.format) return col.format(row)
  const v = field(row, col.key)
  return v === null || v === undefined || v === '' ? DASH : String(v)
}

function keyOf(row: T): string {
  return String(field(row, props.rowKey))
}

/**
 * The phone's second line: "label value" pairs. Each pair stays on one line with its "·" after it,
 * so a wrapped line ends with a dot and the next one starts with a word.
 */
function subLine(row: T): string[] {
  const parts = props.phoneSub
    ? props.phoneSub(row)
    : props.columns.filter((c, i) => i > 0 && c.phone !== 'main').map((c) => `${t(c.label)} ${text(row, c)}`)
  return parts.map((part, i) => `${part}${i < parts.length - 1 ? ' ·' : ''}`)
}

function onRowClick(row: T) {
  if (props.selectable) emit('select', row)
}

function onRowKey(e: KeyboardEvent, row: T) {
  if (props.selectable && (e.key === 'Enter' || e.key === ' ')) {
    e.preventDefault()
    emit('select', row)
  }
}

function onRetry() {
  emit('retry')
}
</script>

<template>
  <div class="gw-table">
    <div v-if="error" class="state error" role="alert">
      <p><span class="mark" aria-hidden="true" />{{ error.message }} <span class="fix">{{ error.fix }}</span></p>
      <button type="button" class="card-link" @click="onRetry">{{ t('Retry') }}</button>
    </div>
    <GwEmpty v-else-if="!loading && rows.length === 0" :text="emptyText"><slot name="empty" /></GwEmpty>
    <div v-else class="table-wrap">
      <table :aria-busy="loading || undefined">
        <caption class="visually-hidden">{{ caption }}</caption>
        <thead>
          <tr>
            <th
              v-for="c in columns"
              :key="c.key"
              scope="col"
              :class="{ n: c.numeric, sub: c.phone !== 'main' && c !== columns[0] }"
              :style="c.width ? { width: c.width } : undefined"
              :title="c.hint ? t(c.hint) : undefined"
            >
              {{ t(c.label) }}
            </th>
          </tr>
        </thead>
        <tbody v-if="loading">
          <tr v-for="i in loadingRows" :key="i">
            <td v-for="c in columns" :key="c.key" :class="{ n: c.numeric, sub: c.phone !== 'main' && c !== columns[0] }">
              <span class="skeleton bar" :class="{ short: c.numeric }" />
            </td>
          </tr>
        </tbody>
        <tbody v-else>
          <tr
            v-for="row in rows"
            :key="keyOf(row)"
            :class="{ selectable }"
            :tabindex="selectable ? 0 : undefined"
            :aria-selected="selectable ? keyOf(row) === selectedKey : undefined"
            @click="onRowClick(row)"
            @keydown="onRowKey($event, row)"
          >
            <td
              v-for="(c, ci) in columns"
              :key="c.key"
              :class="{ n: c.numeric, num: c.numeric, sub: c.phone !== 'main' && ci > 0 }"
            >
              <slot :name="`cell-${c.key}`" :row="row" :value="field(row, c.key)">
                <span :class="{ dash: text(row, c) === DASH }">{{ text(row, c) }}</span>
              </slot>
              <span v-if="ci === 0" class="phone-sub"><span v-for="(part, pi) in subLine(row)" :key="pi" class="pair">{{ part }}</span></span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>

<style scoped>
.state.error { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 16px; padding: 14px 16px; border: 1px solid var(--border); border-radius: var(--radius-control); }
.state.error .fix { color: var(--muted); }
/* A heading with a hint is underlined, so people know it has one. */
th[title] { text-decoration: underline dotted var(--muted); text-underline-offset: 3px; cursor: help; }
.mark { display: inline-block; width: 8px; height: 8px; margin-right: 8px; border-radius: 50%; background: var(--negative); vertical-align: 1px; }
.dash { color: var(--muted); }
.skeleton.bar { display: inline-block; width: 72%; height: 12px; vertical-align: middle; }
.skeleton.bar.short { width: 48px; }
tr.selectable { cursor: pointer; }
tr.selectable:hover td { background: var(--raised); }
tr.selectable:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.phone-sub { display: none; }
.phone-sub .pair { display: inline-block; white-space: nowrap; }
.phone-sub .pair:not(:last-child) { margin-right: 0.3em; }
@media (max-width: 640px) {
  .sub { display: none; }
  /* the rows fold into two-line cards, so the column names sit over nothing; screen readers keep them */
  thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
  .phone-sub { display: block; margin-top: 2px; color: var(--muted); font-size: 13px; line-height: 18px; }
}
</style>
