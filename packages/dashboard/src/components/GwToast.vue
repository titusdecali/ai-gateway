<script setup lang="ts">
import { t } from '../i18n'
import { dismiss, toasts } from '../toast'

// Mounted once, in App.vue. Show a note with toast('Key saved') from any page.
function onDismiss(id: number) {
  dismiss(id)
}

// A leaving toast is taken out of the flow (position: absolute in .toast-leave-active) so the one
// that stays can slide into place. Pin it where it stood first, or it would jump to the corner.
function onBeforeLeave(el: Element) {
  const box = el as HTMLElement
  box.style.top = `${box.offsetTop}px`
  box.style.width = `${box.offsetWidth}px`
}
</script>

<template>
  <TransitionGroup tag="div" name="toast" class="gw-toasts" aria-live="polite" aria-atomic="false" @before-leave="onBeforeLeave">
    <div v-for="item in toasts" :key="item.id" class="gw-toast toast" :class="item.tone" role="status">
      <span class="mark" aria-hidden="true">{{ item.tone === 'error' ? '!' : '✓' }}</span>
      <span class="msg">{{ item.text }}</span>
      <button type="button" class="btn ghost dismiss" :aria-label="t('Dismiss')" @click="onDismiss(item.id)">
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>
      </button>
    </div>
  </TransitionGroup>
</template>

<style scoped>
/* DIRECTION §12: one toast at a time, bottom-right, auto-dismissing (toast.ts owns the timing and
   the "never more than two" stacking rule; this only draws what toast.ts hands it). */
.gw-toasts { position: fixed; right: 20px; bottom: 20px; z-index: 40; display: grid; gap: 8px; justify-items: end; pointer-events: none; }
.gw-toast.toast {
  display: flex; gap: 10px; align-items: flex-start; min-width: 280px; max-width: min(420px, calc(100vw - 32px)); padding: 12px 14px;
  background: var(--surface); color: var(--text); border: 1px solid var(--border-strong);
  border-radius: var(--radius-control); box-shadow: var(--shadow-float); pointer-events: auto;
}
.gw-toast .mark { flex: none; color: var(--accent); font-family: var(--font-mono); font-weight: 700; margin-top: 1px; }
:root[data-theme="light"] .gw-toast .mark { color: var(--selected-fill); }
.gw-toast.error .mark { color: var(--negative); }
.gw-toast .msg { flex: 1; font-size: 13px; color: var(--text); }
.gw-toast .dismiss { flex: none; width: 24px; height: 24px; padding: 0; color: var(--faint); }
.gw-toast .dismiss:hover { background: transparent; opacity: 0.7; color: var(--text); }
.gw-toast svg { width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; }
@media (max-width: 640px) { .gw-toasts { left: 16px; right: 16px; bottom: 16px; } }

/* enter: cause and effect (the action that triggered it). Leave: a little quicker, reusing
   --t-hover — "already decided to leave." --t-ui (200ms) covers the enter at the exact value
   the council specified, so no new token is needed here. */
.toast-move { transition: transform var(--t-hover) var(--ease-out); }
.toast-enter-active { transition: transform var(--t-ui) var(--ease-out), opacity var(--t-ui) var(--ease-out); }
.toast-leave-active { position: absolute; right: 0; transition: transform var(--t-hover) var(--ease-out), opacity var(--t-hover) var(--ease-out); }
.toast-enter-from { transform: translateY(12px); opacity: 0; }
.toast-leave-to { transform: translateY(8px); opacity: 0; }
</style>
