<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { api, ApiError } from '../../api'
import GwButton from '../../components/GwButton.vue'
import GwPanel from '../../components/GwPanel.vue'
import { money } from '../../format'
import { locale, t } from '../../i18n'
import { blocks, type Block } from '../../report-text'
import { shownError } from '../../reports'

// The report panel. Its question: "What do these numbers mean, in words?"
// It opens from the Overview page with that page's filter. One press writes a report on the range.
// Under the report the person can ask questions about the same numbers.
// Each answer says which model wrote it and what it cost, because the gateway pays for it and logs
// it under the namespace gateway.insights like any other call.
// Nothing is kept: closing the panel clears the report and the questions.
const props = defineProps<{
  open: boolean
  /** The Overview page's query for GET /overview. The gateway reads the same numbers from it. */
  filter: Record<string, string>
  rangeText: string
  isAdmin: boolean
}>()
const emit = defineEmits<{ close: [] }>()

interface Answer { text: string; model: string; costUsd: number }
interface Turn { role: 'user' | 'assistant'; content: string; model?: string; costUsd?: number }

const state = ref<{ enabled: boolean; model: string | null } | null>(null)
const report = ref<Answer | null>(null)
const turns = ref<Turn[]>([])
const question = ref('')
const busy = ref<'report' | 'chat' | null>(null)
const error = ref<ApiError | null>(null)
const thread = ref<HTMLElement | null>(null)

const SUGGESTED = ['Why did spend change?', 'Which model could be swapped for a cheaper one?', 'Who uses the most expensive model?']
/** The gateway reads at most this many characters of one question (insights.ts MAX_MESSAGE_CHARS). */
const MAX_QUESTION = 2000

const reportBlocks = computed<Block[]>(() => (report.value ? blocks(report.value.text) : []))
const spent = computed(() => (report.value?.costUsd ?? 0) + turns.value.reduce((a, x) => a + (x.costUsd ?? 0), 0))
const answers = computed(() => (report.value ? 1 : 0) + turns.value.filter((x) => x.role === 'assistant').length)

watch(() => props.open, async (open) => {
  if (!open) return
  error.value = null
  try {
    state.value = await api<{ enabled: boolean; model: string | null }>('/insights')
  } catch (e) {
    error.value = shownError(e)
  }
})

async function onGenerate() {
  busy.value = 'report'
  error.value = null
  try {
    report.value = await api<Answer>('/insights/report', { method: 'POST', body: { filter: props.filter, language: locale.value } })
    turns.value = []
  } catch (e) {
    error.value = shownError(e)
  } finally {
    busy.value = null
  }
}

async function send(text: string) {
  const content = text.trim().slice(0, MAX_QUESTION)
  if (!content || busy.value) return
  turns.value.push({ role: 'user', content })
  question.value = ''
  busy.value = 'chat'
  error.value = null
  await nextTick()
  thread.value?.scrollTo?.({ top: thread.value.scrollHeight })
  try {
    // The report is sent back as the first answer, so a question can refer to it.
    const history = [
      ...(report.value ? [{ role: 'user' as const, content: 'Write the report.' }, { role: 'assistant' as const, content: report.value.text.slice(0, MAX_QUESTION) }] : []),
      ...turns.value.map((x) => ({ role: x.role, content: x.content.slice(0, MAX_QUESTION) })),
    ].slice(-11)
    // A window that starts on an answer would break the user/assistant order some providers require.
    while (history[0]?.role === 'assistant') history.shift()
    const a = await api<Answer>('/insights/chat', { method: 'POST', body: { filter: props.filter, language: locale.value, messages: history } })
    turns.value.push({ role: 'assistant', content: a.text, model: a.model, costUsd: a.costUsd })
  } catch (e) {
    error.value = shownError(e)
    // The question stays in the box, so it can be sent again.
    const last = turns.value.pop()
    if (last) question.value = last.content
  } finally {
    busy.value = null
    await nextTick()
    thread.value?.scrollTo?.({ top: thread.value.scrollHeight })
  }
}

function onAsk() {
  void send(question.value)
}

function onSuggest(e: Event) {
  void send((e.currentTarget as HTMLButtonElement).value)
}

function onClose() {
  report.value = null
  turns.value = []
  question.value = ''
  error.value = null
  emit('close')
}
</script>

<template>
  <GwPanel :open="open" :title="t('Report')" :description="rangeText" @close="onClose">
    <div v-if="state && !state.enabled" class="off">
      <p>{{ t('Reports are turned off on this gateway.') }}</p>
      <p class="muted">{{ t('A report is written by a model the gateway calls. It costs a little each time, and it sends this page\'s numbers and names (apps, people, agents, models) to that model\'s provider. No prompt or answer text is sent: the gateway does not hold any.') }}</p>
      <RouterLink v-if="isAdmin" class="btn primary" to="/settings">{{ t('Turn on in Settings') }}</RouterLink>
      <p v-else class="muted">{{ t('Ask an admin to turn it on in Settings.') }}</p>
    </div>

    <div v-else ref="thread" class="thread">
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
        <button type="button" class="card-link" :disabled="busy !== null" @click="onGenerate">{{ t('Write it again') }}</button>
      </article>

      <ol v-if="turns.length" class="turns" :aria-label="t('Questions and answers')">
        <li v-for="(turn, i) in turns" :key="i" :class="turn.role">
          <template v-if="turn.role === 'user'">{{ turn.content }}</template>
          <template v-else>
            <template v-for="(b, n) in blocks(turn.content)" :key="n">
              <ul v-if="b.kind === 'list'"><li v-for="(item, k) in b.items" :key="k"><template v-for="(s, j) in item" :key="j"><strong v-if="s.bold">{{ s.text }}</strong><template v-else>{{ s.text }}</template></template></li></ul>
              <p v-else><template v-for="(s, j) in b.spans" :key="j"><strong v-if="s.bold">{{ s.text }}</strong><template v-else>{{ s.text }}</template></template></p>
            </template>
            <span class="by">{{ turn.model }}, {{ money(turn.costUsd) }}</span>
          </template>
        </li>
        <li v-if="busy === 'chat'" class="assistant waiting" role="status">{{ t('Reading the numbers') }}</li>
      </ol>

      <p v-if="error" class="error" role="alert">{{ error.message }} <span class="muted">{{ error.fix }}</span></p>
    </div>

    <template v-if="state?.enabled" #footer>
      <form class="ask" @submit.prevent="onAsk">
        <div v-if="!turns.length" class="suggest">
          <button v-for="s in SUGGESTED" :key="s" type="button" class="chip" :value="t(s)" :disabled="busy !== null" @click="onSuggest">{{ t(s) }}</button>
        </div>
        <div class="ask-row">
          <label class="visually-hidden" for="insight-q">{{ t('Ask about these numbers') }}</label>
          <input id="insight-q" v-model="question" class="input" autocomplete="off" :placeholder="t('Ask about these numbers')" :maxlength="MAX_QUESTION" :disabled="busy !== null" />
          <GwButton variant="primary" type="submit" :busy="busy === 'chat'" :disabled="!question.trim()">{{ t('Ask') }}</GwButton>
        </div>
        <p v-if="answers" class="muted small num">{{ answers === 1 ? t('{n} answer, {cost} in this panel', { n: answers, cost: money(spent) }) : t('{n} answers, {cost} in this panel', { n: answers, cost: money(spent) }) }}</p>
      </form>
    </template>
  </GwPanel>
</template>

<style scoped>
.off, .start { display: grid; gap: 12px; justify-items: start; }
.small { font-size: var(--fs-small); }
.thread { display: grid; gap: 20px; align-content: start; }
.report { display: grid; gap: 10px; }
.report h3 { margin-top: 10px; font-size: var(--fs-section); line-height: 22px; font-weight: 600; }
.report h3:first-child { margin-top: 0; }
.report ul, .turns ul { display: grid; gap: 6px; padding-left: 18px; list-style: disc; }
.report p, .report li { max-width: 62ch; }
.by { color: var(--muted); font-size: var(--fs-small); }
.report .card-link { justify-self: start; }
.turns { display: grid; gap: 10px; padding: 0; list-style: none; }
.turns > li { display: grid; gap: 6px; max-width: 92%; padding: 10px 12px; border-radius: var(--radius-card); }
.turns .user { justify-self: end; background: var(--raised); }
.turns .assistant { justify-self: start; border: 1px solid var(--border); background: var(--surface); }
.waiting { color: var(--muted); }
.error { color: var(--negative); }
.ask { display: grid; gap: 8px; width: 100%; }
.ask-row { display: flex; gap: 8px; }
.ask-row .input { flex: 1; min-width: 0; }
.suggest { display: flex; flex-wrap: wrap; gap: 6px; }
.chip { height: 28px; padding: 0 10px; border: 1px solid var(--control); border-radius: var(--radius-chip); background: transparent; color: var(--text); font: inherit; font-size: var(--fs-small); cursor: pointer; }
.chip:hover:not(:disabled) { background: var(--raised); }
.chip:disabled { opacity: 0.6; cursor: not-allowed; }
</style>
