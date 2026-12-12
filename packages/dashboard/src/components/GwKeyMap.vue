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
    <div class="map" role="img" :aria-label="t('Example: one product with three parts, each with its own access key, model choice and spending limit.')">
      <div class="product micro">{{ t('Your product') }}</div>
      <template v-for="(r, i) in ROWS" :key="r.key">
        <div class="branch" :class="{ first: i === 0, last: i === ROWS.length - 1 }" :style="{ gridRow: i + 1 }" />
        <div class="row" :style="{ gridRow: i + 1 }">
          <span class="key mono">{{ r.key }}</span>
          <span class="detail muted">{{ detail(r) }}</span>
        </div>
      </template>
    </div>
    <figcaption class="muted">{{ t('Give each part of your product its own key. Its calls, spend, model choices and spending limit stay separate, and revoking it stops only that part.') }}</figcaption>
  </figure>
</template>

<style scoped>
.key-map { margin: 0; display: grid; gap: 10px; padding: 14px; border: 1px solid var(--border); border-radius: var(--radius-card); background: var(--raised); }
.map { display: grid; grid-template-columns: auto 22px 1fr; align-items: center; row-gap: 0; }
.product { grid-column: 1; grid-row: 1 / span 3; align-self: center; padding: 8px 10px; border: 1px solid var(--text); color: var(--text); background: var(--surface); }
/* The tree: one vertical line joins the three rows, a short line with a tip runs to each key. */
.branch { grid-column: 2; position: relative; align-self: stretch; min-height: 34px; }
.branch::before { content: ''; position: absolute; left: 0; top: 0; bottom: 0; border-left: 1px solid var(--control); }
.branch.first::before { top: 50%; }
.branch.last::before { bottom: 50%; }
.branch::after { content: ''; position: absolute; left: 0; right: 4px; top: 50%; border-top: 1px solid var(--control); }
.row { grid-column: 3; display: flex; flex-wrap: wrap; align-items: center; gap: 2px 10px; padding: 4px 0; }
.key { padding: 3px 8px; font-size: var(--fs-small); white-space: nowrap; overflow-wrap: normal; border: 1px solid var(--control); background: var(--surface); color: var(--text); position: relative; }
.key::before { content: ''; position: absolute; left: -5px; top: 50%; margin-top: -4px; border: 4px solid transparent; border-left-color: var(--control); border-right: 0; }
.detail { font-size: var(--fs-small); white-space: nowrap; }
figcaption { font-size: var(--fs-small); line-height: 18px; }
</style>
