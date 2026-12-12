<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { api, ApiError } from '../../api'
import { askFollowUp } from '../../ask'
import GwButton from '../../components/GwButton.vue'
import GwPanel from '../../components/GwPanel.vue'
import { money } from '../../format'
import { locale, t } from '../../i18n'
import { blocks, type Block } from '../../report-text'
import { shownError } from '../../reports'

// The report panel. Its question: "What do these numbers mean, in words?"
// It opens from the Overview page with that page's filter, and starts writing a report on the range
// at once. With reports off, an admin turns them on and gets a report in one press (the same
// setting as Settings, PUT /insights); anyone else is told to ask an admin.
// The report says which model wrote it and what it cost, because the gateway pays for it and logs
// it under the namespace gateway.insights like any other call.
// Questions go to the Ask drawer (components/GwAsk.vue): "Ask a follow-up" closes this panel and
// opens the drawer with the report in its conversation.
// Nothing is kept here: closing the panel clears the report.
const props = defineProps<{
  open: boolean
  /** The Overview page's query for GET /overview. The gateway reads the same numbers from it. */
  filter: Record<string, string>
  rangeText: string
  isAdmin: boolean
}>()
const emit = defineEmits<{ close: [] }>()

interface Answer { text: string; model: string; costUsd: number }

const state = ref<{ enabled: boolean; model: string | null } | null>(null)
const report = ref<Answer | null>(null)
const busy = ref<'report' | 'turn-on' | null>(null)
const error = ref<ApiError | null>(null)

const reportBlocks = computed<Block[]>(() => (report.value ? blocks(report.value.text) : []))

watch(() => props.open, async (open) => {
  if (!open) return
  error.value = null
  try {
    state.value = await api<{ enabled: boolean; model: string | null }>('/insights')
  } catch (e) {
    error.value = shownError(e)
    return
  }
  // The person opened the panel to read a report, so it starts now. Closed meanwhile: nothing is written.
  if (props.open && state.value.enabled && !report.value && busy.value === null) void onGenerate()
})

/** Turns reports on for the whole gateway (the Settings switch), then writes this report. */
async function onTurnOn() {
  if (!state.value) return
  busy.value = 'turn-on'
  error.value = null
  const next = { enabled: true, model: state.value.model }
  try {
    await api('/insights', { method: 'PUT', body: next })
    state.value = next
  } catch (e) {
    error.value = shownError(e)
    return
  } finally {
    busy.value = null
  }
  await onGenerate()
}

async function onGenerate() {
  busy.value = 'report'
  error.value = null
  try {
    const written = await api<Answer>('/insights/report', { method: 'POST', body: { filter: props.filter, language: locale.value } })
    // Closed while it was being written: the panel keeps nothing.
    if (!props.open) return
    report.value = written
  } catch (e) {
    error.value = shownError(e)
  } finally {
    busy.value = null
  }
}

/** Closes the panel (it is a modal, so the drawer could not be used over it) and opens Ask with this report. */
function onFollowUp() {
  const r = report.value
  if (!r) return
  const label = t('Report on {range}', { range: props.rangeText })
  onClose()
  askFollowUp({ label, text: r.text, model: r.model, costUsd: r.costUsd })
}

function onClose() {
  report.value = null
  error.value = null
  emit('close')
}
</script>

<template>
  <GwPanel :open="open" :title="t('Report')" :description="rangeText" @close="onClose">
    <div v-if="state && !state.enabled" class="off">
      <p>{{ t('Reports are turned off on this gateway.') }}</p>
      <template v-if="isAdmin">
        <GwButton variant="primary" :busy="busy === 'turn-on'" @click="onTurnOn">{{ t('Turn on reports and write one') }}</GwButton>
        <p class="muted small">{{ t('Each report is a paid AI call and sends the page\'s numbers and names to the model\'s provider.') }}</p>
      </template>
      <p v-else class="muted">{{ t('Ask an admin to turn on reports.') }}</p>
      <p v-if="error" class="error" role="alert">{{ error.message }} <span class="muted">{{ error.fix }}</span></p>
    </div>

    <div v-else class="thread">
      <div v-if="!report" class="start">
        <p>{{ t('Write a report on these numbers: what changed against the previous range, where the money goes, and what to check next.') }}</p>
        <GwButton variant="primary" :busy="busy === 'report'" :disabled="!state" @click="onGenerate">{{ t('Generate report') }}</GwButton>
        <p class="muted small">{{ t('Uses {model}. About one cent a report on a mid-priced model. Logged under gateway.insights.', { model: state?.model ?? t('the Fast and smart model choice') }) }}</p>
      </div>

      <article v-else class="report" :aria-label="t('Report')">
        <template v-for="(b, i) in reportBlocks" :key="i">
          <h3 v-if="b.kind === 'heading'"><template v-for="(s, j) in b.spans" :key="j">{{ s.text }}</template></h3>
          <ul v-else-if="b.kind === 'list'">
            <li v-for="(item, k) in b.items" :key="k"><template v-for="(s, j) in item" :key="j"><strong v-if="s.bold">{{ s.text }}</strong><template v-else>{{ s.text }}</template></template></li>
          </ul>
          <p v-else><template v-for="(s, j) in b.spans" :key="j"><strong v-if="s.bold">{{ s.text }}</strong><template v-else>{{ s.text }}</template></template></p>
        </template>
        <p class="by">{{ t('Written by {model} for {cost}. A model wrote this from the numbers on this page. Check a figure against the page before acting on it.', { model: report.model, cost: money(report.costUsd) }) }}</p>
        <div class="after">
          <button type="button" class="card-link" :disabled="busy !== null" @click="onFollowUp">{{ t('Ask a follow-up') }}</button>
          <button type="button" class="card-link" :disabled="busy !== null" @click="onGenerate">{{ t('Write it again') }}</button>
        </div>
      </article>

      <p v-if="error" class="error" role="alert">{{ error.message }} <span class="muted">{{ error.fix }}</span></p>
    </div>

  </GwPanel>
</template>

<style scoped>
.off, .start { display: grid; gap: 12px; justify-items: start; }
.small { font-size: var(--fs-small); }
.thread { display: grid; gap: 20px; align-content: start; }
.report { display: grid; gap: 10px; }
.report h3 { margin-top: 10px; font-size: var(--fs-section); line-height: 22px; font-weight: 600; }
.report h3:first-child { margin-top: 0; }
.report ul { display: grid; gap: 6px; padding-left: 18px; list-style: disc; }
.report p, .report li { max-width: 62ch; }
.by { color: var(--muted); font-size: var(--fs-small); }
.after { display: flex; flex-wrap: wrap; gap: 8px 24px; }
.error { color: var(--negative); }
</style>
