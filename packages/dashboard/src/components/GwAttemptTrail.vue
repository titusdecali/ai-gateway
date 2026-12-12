<script setup lang="ts">
import type { CallAttempt } from '../api'
import { t } from '../i18n'

// The attempt trail: the signature element of this dashboard. A call's attempts as a short chain
// of model names, in the order they were tried. A filled dot marks the attempt that answered; a
// hollow dot with its status marks an attempt that failed. A fallback reads at a glance.
// Used by the setup wizard's test call, Logs, and the Overview.
//   <GwAttemptTrail :attempts="row.attempts" />
// `compact` drops the provider part of each model name ("claude-haiku-4-5", not
// "anthropic/claude-haiku-4-5") for narrow rows. The full name stays in the spoken text and the tooltip.
// `drawIn`: the dots and lines draw in, in try order, instead of appearing all at once. Opt-in and
// off by default — this component also sits in Overview's ranked list and the setup wizard's test
// call, surfaces seen far more often, where an entrance animation would be unwanted motion. Only
// LogDetail's call panel turns it on, once per call the panel's data load finishes loading.
const props = withDefaults(defineProps<{ attempts: CallAttempt[]; compact?: boolean; drawIn?: boolean }>(), { compact: false, drawIn: false })

/** Stagger offset for the i-th dot+line pair: 40ms to the second pair, 25ms for each pair after.
 * Capped at 110ms so the last dot (110ms + its 190ms animation) finishes inside the ~300ms budget. */
function delayMs(i: number): number {
  if (i <= 0) return 0
  return Math.min(40 + (i - 1) * 25, 110)
}

function shown(a: CallAttempt): string {
  return props.compact ? a.model.slice(a.model.indexOf('/') + 1) : a.model
}

function tip(a: CallAttempt): string | undefined {
  if (!props.compact) return a.error ?? undefined
  return a.error ? `${a.model}: ${a.error}` : a.model
}

/** What a failed attempt's status means, in a few words. The common codes get a plain cause
 * (the dashboard's own vocabulary for them); anything else falls back to the raw number. */
function failure(a: CallAttempt): string {
  if (a.status === 0) return t('no answer')
  if (a.status === 200) return t('unusable')
  if (a.status === 429) return t('too busy')
  if (a.status === 401 || a.status === 403) return t('key rejected')
  if (a.status >= 500) return t('no answer from the provider')
  return String(a.status)
}

function spoken(a: CallAttempt): string {
  if (a.status === 200 && !a.error) return t('{model} answered', { model: a.model })
  const why = a.status === 0 ? t('no answer') : failure(a) === String(a.status) ? `HTTP ${a.status}` : failure(a)
  return a.error
    ? t('{model} failed, {why}: {error}', { model: a.model, why, error: a.error })
    : t('{model} failed, {why}', { model: a.model, why })
}
</script>

<template>
  <ol class="trail" :class="{ 'draw-in': drawIn }" :aria-label="t('Tries, in order')">
    <li v-if="attempts.length === 0" class="none">{{ t('No provider was called.') }}</li>
    <li
      v-for="(a, i) in attempts"
      :key="i"
      :class="a.status === 200 && !a.error ? 'ok' : 'failed'"
      :title="tip(a)"
      :style="drawIn ? { '--stagger': `${delayMs(i)}ms` } : undefined"
    >
      <span class="visually-hidden">{{ spoken(a) }}</span>
      <span aria-hidden="true" class="dot" />
      <span aria-hidden="true" class="model">{{ shown(a) }}</span>
      <span v-if="!(a.status === 200 && !a.error)" aria-hidden="true" class="status">{{ failure(a) }}</span>
    </li>
  </ol>
</template>

<style scoped>
.trail { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 0; margin: 0; padding: 0; list-style: none; font-size: 14px; }
li { display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; }
/* a plain visual break between attempts, not a dash: a screen reader must never read it, and the
   spoken text on each step already says whether it failed and why. */
li + li::before { content: ""; width: 14px; height: 1px; margin: 0 8px; background: var(--border-strong); }
.dot { width: 7px; height: 7px; flex: none; border-radius: 50%; }
.ok .dot { background: var(--text); }
.failed .dot { border: 1.5px solid var(--muted); }
.failed .model { color: var(--muted); }
.status { color: var(--negative); font-size: 12px; font-variant-numeric: tabular-nums; }
.none { color: var(--muted); }

/* B7: draws in, in try order — opt-in via drawIn, so this never fires on the frequent surfaces
   (Overview, the setup wizard's test call) that render this component without it. */
.draw-in .dot {
  animation: dot-in 190ms var(--ease-out, ease) backwards;
  animation-delay: var(--stagger, 0ms);
}
@keyframes dot-in { from { opacity: 0; transform: scale(0.6); } }
.draw-in li + li::before {
  transform-origin: left;
  animation: line-in 160ms var(--ease-out, ease) backwards;
  animation-delay: var(--stagger, 0ms);
}
@keyframes line-in { from { transform: scaleX(0); } }
@media (prefers-reduced-motion: reduce) { .draw-in .dot, .draw-in li + li::before { animation: none; } }
</style>
