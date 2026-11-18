<script setup lang="ts">
import { dismiss, toasts } from '../toast'

// Mounted once, in App.vue. Show a note with toast('Key saved') from any page.
function onDismiss(id: number) {
  dismiss(id)
}
</script>

<template>
  <div class="gw-toasts" aria-live="polite" aria-atomic="false">
    <div v-for="t in toasts" :key="t.id" class="gw-toast" :class="t.tone" role="status">
      <span>{{ t.text }}</span>
      <button type="button" class="btn ghost" aria-label="Dismiss" @click="onDismiss(t.id)">
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>
      </button>
    </div>
  </div>
</template>

<style scoped>
.gw-toasts { position: fixed; right: 24px; bottom: 24px; z-index: 40; display: grid; gap: 8px; justify-items: end; pointer-events: none; }
.gw-toast {
  display: flex; align-items: center; gap: 8px; max-width: min(420px, calc(100vw - 32px)); padding: 6px 6px 6px 14px;
  background: var(--primary); color: var(--primary-ink); border-radius: var(--radius-card); box-shadow: var(--shadow-float); pointer-events: auto;
}
.gw-toast.error { background: var(--surface); color: var(--negative); border: 1px solid var(--border); }
.gw-toast .btn { width: 28px; height: 28px; padding: 0; color: inherit; }
.gw-toast .btn:hover { background: transparent; opacity: 0.7; }
.gw-toast svg { width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; }
@media (max-width: 640px) { .gw-toasts { left: 16px; right: 16px; bottom: 16px; } }
</style>
