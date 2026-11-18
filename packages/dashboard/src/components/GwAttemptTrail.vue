<script setup lang="ts">
import type { CallAttempt } from '../api'

// The attempt trail: the signature element of this dashboard. A call's attempts as a short chain
// of model names, in the order they were tried. A filled dot marks the attempt that answered; a
// hollow dot with its status marks an attempt that failed. A fallback reads at a glance.
// Used by the setup wizard's test call, and by Logs and the Overview in later tasks.
//   <GwAttemptTrail :attempts="row.attempts" />
defineProps<{ attempts: CallAttempt[] }>()

/** What a failed attempt's status means, in a few words. */
function failure(a: CallAttempt): string {
  if (a.status === 0) return 'no answer'
  if (a.status === 200) return 'unusable'
  return String(a.status)
}

function spoken(a: CallAttempt): string {
  if (a.status === 200 && !a.error) return `${a.model} answered`
  return `${a.model} failed, ${a.status === 0 ? 'no answer' : `HTTP ${a.status}`}${a.error ? `: ${a.error}` : ''}`
}
</script>

<template>
  <ol class="trail" aria-label="Attempts, in order">
    <li v-if="attempts.length === 0" class="none">No provider was called.</li>
    <li v-for="(a, i) in attempts" :key="i" :class="a.status === 200 && !a.error ? 'ok' : 'failed'" :title="a.error ?? undefined">
      <span class="visually-hidden">{{ spoken(a) }}</span>
      <span aria-hidden="true" class="dot" />
      <span aria-hidden="true" class="model">{{ a.model }}</span>
      <span v-if="!(a.status === 200 && !a.error)" aria-hidden="true" class="status">{{ failure(a) }}</span>
    </li>
  </ol>
</template>

<style scoped>
.trail { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 0; margin: 0; padding: 0; list-style: none; }
li { display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; }
li + li::before { content: ""; width: 16px; height: 1px; margin: 0 8px; background: var(--muted); }
.dot { width: 8px; height: 8px; flex: none; border-radius: 50%; }
.ok .dot { background: var(--text); }
.failed .dot { border: 1.5px solid var(--muted); }
.failed .model { color: var(--muted); }
.status { color: var(--negative); font-size: var(--fs-small); font-variant-numeric: tabular-nums; }
.none { color: var(--muted); }
</style>
