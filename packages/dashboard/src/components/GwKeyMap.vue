<script setup lang="ts">
import { t } from '../i18n'
import { tierName } from '../models-logic'

// A small picture of how access keys split one product: each part gets its own key, and each key
// carries its own model choice and spending limit. HTML, not an image, so the Korean text fits and
// both themes draw it from the same tokens.
const ROWS: { key: string; tier: string; usd: number | null }[] = [
  { key: 'support-chat', tier: 'smartest', usd: 200 },
  { key: 'invoice-reader', tier: 'cheapest', usd: 20 },
  { key: 'nightly-report', tier: 'free', usd: null },
]
function detail(r: { tier: string; usd: number | null }): string {
  return r.usd === null ? tierName(r.tier) : t('{tier} · {amount} a month', { tier: tierName(r.tier), amount: `$${r.usd}` })
}
</script>

<template>
  <figure class="key-map">
    <div class="diagram" role="img" :aria-label="t('Example: one product with three parts, each with its own access key, model choice and spending limit.')">
      <div class="diagram-row">
        <div class="diagram-main">{{ t('Your product') }}</div>
        <div class="diagram-branches">
          <div v-for="r in ROWS" :key="r.key" class="diagram-branch">
            <span class="nm">{{ r.key }}</span>
            <span class="meta">{{ detail(r) }}</span>
          </div>
        </div>
      </div>
      <figcaption class="diagram-note">{{ t('Give each part of your product its own key. Its calls, spend, model choices and spending limit stay separate, and revoking it stops only that part.') }}</figcaption>
    </div>
  </figure>
</template>

<style scoped>
.key-map { margin: 0; }
/* the direction's own "diagram" box: a dashed frame (it is not a choice control, but the one other
   dashed-adjacent texture the spec allows alongside the grid margin), never a card border. */
.diagram { border: 1px dashed var(--border-strong); border-radius: var(--radius-card); padding: 18px; }
.diagram-row { display: flex; align-items: center; gap: 14px; }
.diagram-main {
  flex: none; border: 1px solid var(--border-strong); border-radius: var(--radius-control);
  padding: 10px 14px; font-family: var(--font-mono); font-size: 11px; letter-spacing: 0.04em; text-transform: uppercase;
  color: var(--text); white-space: nowrap;
}
:global(:root[lang="ko"]) .diagram-main { letter-spacing: 0; text-transform: none; }
.diagram-branches { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 8px; position: relative; padding-left: 14px; }
.diagram-branches::before { content: ''; position: absolute; left: 0; top: 10px; bottom: 10px; border-left: 1px dashed var(--border-strong); }
.diagram-branch {
  display: flex; justify-content: space-between; align-items: center; gap: 10px; min-width: 0;
  border: 1px dashed var(--border-strong); border-radius: var(--radius-control); padding: 7px 10px; position: relative;
}
.diagram-branch::before { content: ''; position: absolute; left: -14px; top: 50%; width: 14px; border-top: 1px dashed var(--border-strong); }
.diagram-branch .nm { font-family: var(--font-mono); font-size: 11px; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.diagram-branch .meta { font-size: 11px; color: var(--faint); white-space: nowrap; }
.diagram-note { font-size: 12px; color: var(--muted); line-height: 1.6; margin-top: 16px; }

/* phone (390px panel, GwPanel's own breakpoint): the row layout's nowrap name+meta forced the
   diagram wider than the panel, clipping everything to its right (r1-devil #5 / r1-visual #1 /
   r1-simplifier #3). Stack instead: product box on top, keys under it, each key's detail under
   its name — and never let any child force sideways scroll. */
@media (max-width: 480px) {
  .diagram-row { flex-direction: column; align-items: stretch; gap: 10px; }
  .diagram-main { width: 100%; white-space: normal; text-align: center; }
  .diagram-branches { padding-left: 0; }
  .diagram-branches::before { display: none; }
  .diagram-branch { flex-direction: column; align-items: stretch; gap: 2px; padding-left: 10px; }
  .diagram-branch::before { display: none; }
  .diagram-branch .nm { white-space: normal; overflow: visible; text-overflow: clip; overflow-wrap: anywhere; }
  .diagram-branch .meta { white-space: normal; overflow-wrap: anywhere; }
}
</style>
