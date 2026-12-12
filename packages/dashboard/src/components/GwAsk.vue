<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch, type ComponentPublicInstance } from 'vue'
import type { AskChart } from '../api'
import { askState, canAsk, chartValue, closeAsk, costText, coverText, EXAMPLES, MAX_QUESTION, newChat, openAsk, send, turnOnAndAsk } from '../ask'
import { Charts } from '../charts'
import { t } from '../i18n'
import { blocks } from '../report-text'
import { session } from '../session'
import GwButton from './GwButton.vue'

// The Ask drawer: questions about spend, calls, apps, people and models, answered by a model the
// gateway calls (POST /insights/ask). Mounted once in GwShell. It opens only when the person asks:
// the Ask button in the frame, or "/" when focus is not in a field. Nothing opens it by itself.
//
// Not a modal: on a desktop the page stays visible and usable beside it. Escape or the close button
// closes it, and focus goes back to the button that opened it. The conversation lives in ask.ts.
//
// An answer is plain text drawn as lines and "- " bullets with the page's own elements, never as
// HTML, and at most one chart: a bar list (one series), a line (charts.ts), or a table. The Overview's
// "Generate report" writes its report here too, as an answer with headings (ask.ts askReport).

const input = ref<HTMLInputElement | null>(null)
const closeButton = ref<HTMLButtonElement | null>(null)
const thread = ref<HTMLElement | null>(null)

const isAdmin = computed(() => session.state?.user?.role === 'admin')
const settings = computed(() => askState.settings)
const off = computed(() => settings.value !== null && !settings.value.enabled)
/** A viewer with Ask off has nothing to type: only the line telling them who can turn it on. */
const canType = computed(() => settings.value !== null && (settings.value.enabled || isAdmin.value))

function focusInput() {
  ;(input.value ?? closeButton.value)?.focus()
}

watch(() => askState.open, async (open) => {
  if (!open) return
  await nextTick()
  focusInput()
  scrollDown()
}, { flush: 'post' })

// Settings arrive after the drawer opened: the box appears then, so focus moves to it.
watch(canType, async (yes) => {
  if (!yes || !askState.open) return
  await nextTick()
  focusInput()
})

watch(() => askState.turns.length + (askState.busy ? 0.5 : 0), async () => {
  await nextTick()
  scrollDown()
})

function scrollDown() {
  thread.value?.scrollTo?.({ top: thread.value.scrollHeight })
}

/** The Ask button that is on screen: the sidebar one on a desktop, the top bar one on a phone. */
function visibleButton(): HTMLElement | null {
  const all = [...document.querySelectorAll<HTMLElement>('[data-ask-open]')]
  return all.find((b) => b.offsetParent !== null) ?? all[0] ?? null
}

function onClose() {
  closeAsk(visibleButton())?.focus()
}

function onDrawerKey(e: KeyboardEvent) {
  if (e.key !== 'Escape') return
  e.preventDefault()
  onClose()
}

/** "/" opens the drawer, or moves focus to its box, unless the person is typing somewhere or a panel is open. */
function onGlobalKey(e: KeyboardEvent) {
  if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented || !canAsk()) return
  const el = e.target as HTMLElement | null
  if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.closest('[role="combobox"], [role="listbox"]'))) return
  if (document.querySelector('dialog[open]')) return
  e.preventDefault()
  if (askState.open) focusInput()
  else openAsk()
}

onMounted(() => document.addEventListener('keydown', onGlobalKey))
onBeforeUnmount(() => document.removeEventListener('keydown', onGlobalKey))

function onSubmit() {
  if (off.value) void turnOnAndAsk()
  else void send(askState.draft)
}

function onExample(e: Event) {
  askState.draft = (e.currentTarget as HTMLButtonElement).value
  input.value?.focus()
}

function onNewChat() {
  newChat()
  input.value?.focus()
}

/** A bar's length: its share of the largest value in the chart. */
function share(chart: AskChart, k: number): string {
  const values = chart.series[0]!.values
  const top = Math.max(0, ...values)
  return top > 0 ? `${Math.max(0, values[k]! / top) * 100}%` : '0%'
}

/** A one-series bar chart is a ranked list; more series read better as a table. */
const isBars = (chart: AskChart) => chart.type === 'bar' && chart.series.length === 1

// Line charts are drawn by charts.ts into their element, once per chart. Labels and names were
// stripped of markup characters in ask.ts safeChart, because charts.ts writes its tooltip as HTML.
const drawn = new WeakMap<HTMLElement, AskChart>()
function onChartEl(el: Element | ComponentPublicInstance | null) {
  if (!(el instanceof HTMLElement)) return
  const chart = askState.turns[Number(el.dataset.turn)]?.chart
  if (!chart || chart.type !== 'line' || drawn.get(el) === chart) return
  drawn.set(el, chart)
  const format = (v: number) => chartValue(chart.unit, v)
  Charts.line(el, { labels: chart.labels, series: chart.series, format, height: 180, min: 0, max: undefined, annotations: undefined, reference: undefined })
}
</script>

<template>
  <Transition name="ask-drawer">
  <div v-if="askState.open" class="ask-drawer" role="dialog" :aria-label="t('Ask')" @keydown="onDrawerKey">
    <header class="head">
      <h2>{{ t('Ask') }}</h2>
      <button v-if="askState.turns.length" type="button" class="link" @click="onNewChat">{{ t('New chat') }}</button>
      <button ref="closeButton" type="button" class="btn ghost close" :aria-label="t('Close')" @click="onClose">
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>
      </button>
    </header>

    <div ref="thread" class="thread">
      <p v-if="off && !isAdmin">{{ t('Ask an admin to turn on Ask in Settings.') }}</p>
      <div v-else-if="canType && (off || !askState.turns.length)" class="intro">
        <p v-if="off">{{ t("Each answer is a paid AI call on your provider keys that sends usage numbers and names to the model's provider.") }}</p>
        <p v-if="!askState.turns.length" class="muted">{{ t('Ask about spend, calls, apps, people or models.') }}</p>
        <div v-if="!askState.turns.length" class="examples">
          <button v-for="q in EXAMPLES" :key="q" type="button" class="chip" :value="t(q)" @click="onExample">{{ t(q) }}</button>
        </div>
      </div>

      <TransitionGroup tag="ol" name="turn" class="turns" :aria-label="t('Questions and answers')" aria-live="polite">
        <li v-for="(turn, i) in askState.turns" :key="i" :class="turn.role">
          <p v-if="turn.role === 'user'">{{ turn.content }}</p>
          <template v-else>
            <p v-if="turn.plan?.fallback" class="muted">{{ t('The dates in your question were not clear, so this covers the last 30 days.') }}</p>
            <template v-for="(b, n) in blocks(turn.content)" :key="n">
              <ul v-if="b.kind === 'list'"><li v-for="(item, k) in b.items" :key="k"><template v-for="(s, j) in item" :key="j"><strong v-if="s.bold">{{ s.text }}</strong><template v-else>{{ s.text }}</template></template></li></ul>
              <p v-else :class="{ heading: b.kind === 'heading' }"><template v-for="(s, j) in b.spans" :key="j"><strong v-if="s.bold">{{ s.text }}</strong><template v-else>{{ s.text }}</template></template></p>
            </template>
            <figure v-if="turn.chart" class="chart">
              <figcaption>{{ turn.chart.title }}</figcaption>
              <ol v-if="isBars(turn.chart)" class="bars">
                <li v-for="(label, k) in turn.chart.labels" :key="k">
                  <span class="label" :title="label">{{ label }}</span>
                  <span class="num">{{ chartValue(turn.chart.unit, turn.chart.series[0]!.values[k]!) }}</span>
                  <span class="track" aria-hidden="true"><span class="fill" :class="{ lead: share(turn.chart, k) === '100%' }" :style="{ width: share(turn.chart, k) }" /></span>
                </li>
              </ol>
              <div v-else-if="turn.chart.type === 'line'" :ref="onChartEl" class="line" :data-turn="i" />
              <div v-else class="table-wrap">
                <table>
                  <thead><tr><th scope="col" /><th v-for="s in turn.chart.series" :key="s.name" scope="col" class="num">{{ s.name }}</th></tr></thead>
                  <tbody>
                    <tr v-for="(label, k) in turn.chart.labels" :key="k">
                      <th scope="row">{{ label }}</th>
                      <td v-for="s in turn.chart.series" :key="s.name" class="num">{{ chartValue(turn.chart.unit, s.values[k]!) }}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </figure>
            <p class="by">
              <span v-if="turn.model">{{ t('{model} · {cost}', { model: turn.model, cost: costText(turn.costUsd) }) }}</span>
              <span v-if="turn.range">{{ coverText(turn) }}</span>
            </p>
          </template>
        </li>
        <li v-if="askState.busy === 'ask'" key="waiting-ask" class="assistant waiting" role="status">{{ t('Reading the numbers') }}</li>
        <li v-else-if="askState.busy === 'report'" key="waiting-report" class="assistant waiting" role="status">{{ t('Writing the report') }}</li>
      </TransitionGroup>

      <p v-if="askState.error" class="error" role="alert">{{ askState.error.message }} <span class="muted">{{ askState.error.fix }}</span></p>
    </div>

    <form v-if="canType" class="ask-form" @submit.prevent="onSubmit">
      <label class="visually-hidden" for="gw-ask-q">{{ t('Your question') }}</label>
      <input
        id="gw-ask-q"
        ref="input"
        v-model="askState.draft"
        class="input"
        autocomplete="off"
        :placeholder="t('Ask a question')"
        :maxlength="MAX_QUESTION"
        :disabled="askState.busy !== null"
      />
      <GwButton v-if="off" variant="primary" type="submit" :busy="askState.busy === 'turn-on'">{{ t('Turn on and ask') }}</GwButton>
      <GwButton v-else variant="primary" type="submit" :busy="askState.busy === 'ask' || askState.busy === 'report'" :disabled="!askState.draft.trim()">{{ t('Ask') }}</GwButton>
    </form>
  </div>
  </Transition>
</template>

<style scoped>
.ask-drawer {
  position: fixed; top: 0; right: 0; bottom: 0; z-index: 30; width: 420px; max-width: 100vw;
  display: flex; flex-direction: column; background: var(--ground); color: var(--text);
  border-left: 1px solid var(--border-strong); box-shadow: var(--shadow-float);
}
/* close reverses open (B1): same path, exit 20ms quicker — "already decided to leave." A real
   <Transition> (not v-if alone) so Vue cancels and reverses a reopen mid-close natively, instead
   of a keyframe restarting from zero. --t-exit lands in app.css via Batch B; the var() fallback
   keeps this correct either way. */
.ask-drawer-enter-active { transition: transform var(--t-ui, 200ms) var(--ease-out, ease), opacity var(--t-ui, 200ms) var(--ease-out, ease); }
.ask-drawer-leave-active { transition: transform var(--t-exit, 180ms) var(--ease-out, ease), opacity var(--t-exit, 180ms) var(--ease-out, ease); }
.ask-drawer-enter-from, .ask-drawer-leave-to { transform: translateX(24px); opacity: 0; }
@media (prefers-reduced-motion: reduce) { .ask-drawer-enter-active, .ask-drawer-leave-active { transition: none; } }
.head { display: flex; align-items: center; gap: 12px; padding: 12px 12px 12px var(--card-pad); border-bottom: 1px solid var(--border); }
.head h2 { flex: 1; font-size: 16px; line-height: 24px; font-weight: 600; }
.link { padding: 0; border: 0; background: none; color: var(--muted); font: inherit; font-size: 12px; cursor: pointer; text-underline-offset: 3px; }
.link:hover { color: var(--text); text-decoration: underline; }
.close {
  width: 28px; height: 28px; padding: 0; flex: none;
  border: 1px dashed var(--border-strong); border-radius: var(--radius-control); background: transparent; color: var(--muted);
}
.close:hover { color: var(--text); }
.close svg { width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; }
.thread { flex: 1; overflow: auto; padding: var(--card-pad); display: grid; align-content: start; gap: 16px; }
.intro { display: grid; gap: 12px; }
.muted { color: var(--muted); }
.examples { display: flex; flex-wrap: wrap; gap: 6px; }
.chip {
  min-height: 32px; padding: 4px 10px; border: 1px dashed var(--border-strong); border-radius: var(--radius-chip);
  background: transparent; color: var(--muted); font: inherit; font-size: 12px; text-align: left; cursor: pointer;
}
.chip:hover { color: var(--text); border-color: var(--text); }
.turns { display: grid; gap: 14px; padding: 0; list-style: none; }
.turns > li { display: grid; gap: 8px; min-width: 0; }
/* B6: a new turn lands, then its chart grows in ~100ms after — one handoff, not two reveals.
   The waiting line fades out as the real content fades in (turn-leave-active) rather than being
   yanked by the v-else-if swap. A second question can't fire mid-answer (askState.busy), so
   there's no interrupt case beyond the TransitionGroup's own retargeting. */
.turn-enter-active { transition: transform 160ms var(--ease-out, ease), opacity 160ms var(--ease-out, ease); }
.turn-enter-from { transform: translateY(6px); opacity: 0; }
.turn-leave-active { transition: opacity 100ms var(--ease-out, ease); }
.turn-leave-to { opacity: 0; }
@media (prefers-reduced-motion: reduce) { .turn-enter-active, .turn-leave-active { transition: none; } }
.turns > li.user { justify-self: end; max-width: 88%; padding: 8px 12px; border-radius: var(--radius-card); background: var(--raised); }
.turns ul { display: grid; gap: 4px; padding-left: 18px; list-style: disc; }
.heading { font-weight: 600; }
.heading:not(:first-child) { margin-top: 8px; }
.by { display: flex; flex-wrap: wrap; gap: 4px 12px; color: var(--faint); font-family: var(--font-mono); font-size: 12px; }
.waiting { color: var(--muted); }
.error { color: var(--negative); }
.chart {
  display: grid; gap: 8px; margin: 4px 0 0; padding: 12px; border: 1px solid var(--border); border-radius: var(--radius-card); min-width: 0;
  transform-origin: bottom;
  animation-name: chart-in; animation-duration: 180ms; animation-timing-function: var(--ease-out, ease);
  animation-delay: 100ms; animation-fill-mode: backwards;
}
@keyframes chart-in { from { transform: scaleY(0.92); opacity: 0; } }
@media (prefers-reduced-motion: reduce) { .chart { animation: none; } }
figcaption { font-weight: 600; font-size: 14px; }
.bars { display: grid; padding: 0; list-style: none; }
.bars li { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; column-gap: 12px; row-gap: 4px; padding: 6px 0; }
.bars li + li { border-top: 1px solid var(--rule); }
.bars .label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bars .num { font-weight: 600; font-variant-numeric: tabular-nums; }
/* the same thick-bar language as the Overview's ranked lists (app.css .meter-thick): a neutral fill,
   solid accent on the one row that leads. */
.track { grid-column: 1 / -1; height: 8px; border-radius: 2px; background: var(--rule); overflow: hidden; }
.fill { display: block; height: 8px; background: var(--border-strong); }
.fill.lead { background: var(--accent); }
:root[data-theme="light"] .fill.lead { background: var(--selected-fill); }
.line { position: relative; min-width: 0; }
.table-wrap { overflow-x: auto; }
table { width: 100%; border-collapse: collapse; font-size: 12px; }
th, td { padding: 6px 8px; border-top: 1px solid var(--rule); text-align: left; }
thead th { border-top: 0; font-family: var(--font-mono); letter-spacing: 0.04em; text-transform: uppercase; color: var(--faint); font-weight: 500; }
:global(:root[lang="ko"]) thead th { letter-spacing: 0; text-transform: none; }
td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
.ask-form { display: flex; gap: 8px; padding: 12px var(--card-pad); border-top: 1px solid var(--border); }
.ask-form .input { flex: 1; min-width: 0; }
@media (max-width: 640px) {
  .ask-drawer { width: 100vw; border-left: 0; }
  .close { width: 44px; height: 44px; }
  .link { min-height: 44px; padding: 0 8px; font-size: 14px; }
  .ask-form { padding-bottom: max(12px, env(safe-area-inset-bottom)); }
}
</style>
