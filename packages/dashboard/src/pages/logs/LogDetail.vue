<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { ApiError } from '../../api'
import { api } from '../../api'
import GwAttemptTrail from '../../components/GwAttemptTrail.vue'
import GwCopy from '../../components/GwCopy.vue'
import GwPanel from '../../components/GwPanel.vue'
import { count, DASH, duration, money } from '../../format'
import { actorName, loadRuleNames, type Person, RULE_KIND_TEXT, shownError, type LogDetail } from '../../reports'
import { callSummary, longTime } from './log-text'

// The detail panel of one call. It answers the Logs screen's question, "What happened on this
// call?": a sentence first, then the attempt trail (the order the models were tried and how each
// one ended), the rule hits by rule name, every field, and the metadata as keys and values.
// The open call's id is in the URL (?call=), so a link opens this panel.
const props = defineProps<{ id: string | null; people: Map<string, Person> }>()
const emit = defineEmits<{ close: [] }>()

const row = ref<LogDetail | null>(null)
const loading = ref(false)
const error = ref<ApiError | null>(null)
const ruleNames = ref<Map<string, string>>(new Map())

async function load(id: string | null) {
  row.value = null
  error.value = null
  if (id === null) return
  loading.value = true
  try {
    const [r, names] = await Promise.all([api<LogDetail>(`/logs/${encodeURIComponent(id)}`), loadRuleNames()])
    if (id !== props.id) return
    row.value = r
    ruleNames.value = names
  } catch (e) {
    if (id === props.id) error.value = shownError(e)
  } finally {
    if (id === props.id) loading.value = false
  }
}

watch(() => props.id, load, { immediate: true })

function onClose() {
  emit('close')
}

function onRetry() {
  void load(props.id)
}

const title = computed(() => (row.value ? `Call at ${longTime(row.value.time)}` : 'Call'))
const summary = computed(() => (row.value ? callSummary(row.value) : ''))
const failedAttempts = computed(() => row.value?.attempts.filter((a) => a.status !== 200 || a.error) ?? [])

const who = computed(() => {
  const r = row.value
  if (!r) return { actor: DASH, owner: DASH }
  const actor = actorName(r.actor_id, props.people) ?? DASH
  return { actor: r.actor_type ? `${actor} (${r.actor_type})` : actor, owner: actorName(r.owner_id, props.people) ?? DASH }
})

const hits = computed(() => (row.value?.rule_hits ?? []).map((h) => ({
  key: `${h.rule_id}-${h.kind}`,
  name: ruleNames.value.get(h.rule_id) ?? RULE_KIND_TEXT[h.kind] ?? h.kind,
  action: h.action === 'block' ? 'blocked' : 'flagged',
  judge: h.p_yes === undefined ? null : `judge ${h.p_yes.toFixed(2)}`,
  blockedThis: row.value?.rule_id === h.rule_id && h.action === 'block',
})))

const fields = computed<[string, string][]>(() => {
  const r = row.value
  if (!r) return []
  const tokens = r.input_tokens || r.output_tokens
    ? `${count(r.input_tokens)} in, ${count(r.output_tokens)} out${r.cached_tokens ? `, ${count(r.cached_tokens)} cached` : ''}`
    : '0'
  return [
    ['Namespace', r.namespace ?? DASH],
    ['Tier', r.tier ?? DASH],
    ['Purpose', r.purpose ?? DASH],
    ['Actor', who.value.actor],
    ['Owner', who.value.owner],
    ['Model', r.model ?? DASH],
    ['Provider key', r.provider_key_label ?? DASH],
    ['Tokens', tokens],
    ['Cost', r.cost_source ? `${money(r.cost_usd)} (${r.cost_source === 'computed' ? 'computed from the catalog price' : 'reported by the provider'})` : money(r.cost_usd)],
    ['Latency', duration(r.latency_ms)],
    ['Attempts', String(r.attempt_count)],
    ['Error code', r.error_code ?? DASH],
  ]
})

const metadata = computed(() => {
  const m = row.value?.metadata
  if (!m || typeof m !== 'object') return []
  return Object.entries(m).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)] as [string, string])
})
</script>

<template>
  <GwPanel :open="id !== null" :title="title" @close="onClose">
    <div v-if="loading" class="loading" aria-busy="true">
      <span class="skeleton line" /><span class="skeleton line short" /><span class="skeleton block" />
    </div>
    <div v-else-if="error" class="error" role="alert">
      <p>{{ error.message }} <span class="muted">{{ error.fix }}</span></p>
      <button type="button" class="card-link" @click="onRetry">Retry</button>
    </div>
    <template v-else-if="row">
      <p class="summary" :class="row.status">{{ summary }}</p>

      <section aria-labelledby="attempts-title">
        <h3 id="attempts-title">Attempts</h3>
        <GwAttemptTrail :attempts="row.attempts" />
        <ul v-if="failedAttempts.length" class="attempt-errors">
          <li v-for="(a, i) in failedAttempts" :key="i">
            <span class="code num">{{ a.status === 0 ? 'no answer' : a.status }}</span>
            <span>{{ a.model }}: {{ a.error ?? 'the answer could not be used' }}{{ a.mayHaveBilled ? '. The provider may have billed it.' : '' }}</span>
          </li>
        </ul>
      </section>

      <section v-if="hits.length" aria-labelledby="hits-title">
        <h3 id="hits-title">Rule hits</h3>
        <ul class="hits">
          <li v-for="h in hits" :key="h.key">
            <span class="name">{{ h.name }}</span>
            <span class="pill" :class="h.blockedThis ? 'neg' : 'warn'">{{ h.action }}</span>
            <span v-if="h.judge" class="muted num">{{ h.judge }}</span>
          </li>
        </ul>
      </section>

      <section aria-labelledby="fields-title">
        <h3 id="fields-title">Fields</h3>
        <dl class="kv">
          <template v-for="[k, v] in fields" :key="k">
            <dt>{{ k }}</dt><dd :class="{ dash: v === DASH }">{{ v }}</dd>
          </template>
          <dt>Request id</dt>
          <dd class="with-copy">
            <span v-if="row.request_id" class="mono">{{ row.request_id }}</span><span v-else class="dash">{{ DASH }}</span>
            <GwCopy v-if="row.request_id" :text="row.request_id" label="Copy" />
          </dd>
          <dt>Log id</dt>
          <dd class="with-copy"><span class="mono">{{ row.id }}</span><GwCopy :text="row.id" label="Copy" /></dd>
        </dl>
      </section>

      <section aria-labelledby="meta-title">
        <h3 id="meta-title">Metadata</h3>
        <dl v-if="metadata.length" class="kv">
          <template v-for="[k, v] in metadata" :key="k">
            <dt class="mono">{{ k }}</dt><dd>{{ v }}</dd>
          </template>
        </dl>
        <p v-else class="muted">The caller sent no metadata.</p>
      </section>
    </template>
  </GwPanel>
</template>

<style scoped>
section { display: grid; gap: 10px; }
h3 { font-size: var(--fs-body); font-weight: 600; }
.summary { font-size: var(--fs-section); line-height: 24px; }
.attempt-errors { display: grid; gap: 6px; color: var(--muted); font-size: var(--fs-small); line-height: 18px; }
.attempt-errors li { display: grid; grid-template-columns: 64px minmax(0, 1fr); gap: 8px; }
.code { color: var(--text); }
.hits { display: grid; gap: 8px; }
.hits li { display: flex; align-items: center; gap: 8px; }
.hits .name { flex: 1; min-width: 0; }
.kv { display: grid; grid-template-columns: 120px minmax(0, 1fr); column-gap: 16px; }
.kv dt, .kv dd { padding: 7px 0; border-top: 1px solid var(--rule); }
.kv dt { color: var(--muted); }
.kv dd { overflow-wrap: anywhere; }
.dash { color: var(--muted); }
.with-copy { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.loading { display: grid; gap: 12px; }
.line { display: block; height: 20px; width: 80%; }
.line.short { width: 50%; }
.block { display: block; height: 240px; }
.error { display: grid; gap: 8px; }
</style>
