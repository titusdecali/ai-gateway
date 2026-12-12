<script setup lang="ts">
import { t } from '../i18n'
import { nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'

// The side panel every form opens in. A modal <dialog>: the browser keeps focus inside it,
// Escape closes it, and focus goes back to the control that opened it.
// The parent owns `open`; the panel asks to close with the `close` event. Clear any secret the
// form held (a provider key, a new token) in the parent's close handler.
//   <GwPanel :open="adding" title="Add a provider key" @close="onClose">
//     ...fields...
//     <template #footer><GwButton variant="primary" type="submit" form="key-form">Save key</GwButton></template>
//   </GwPanel>
const props = defineProps<{ open: boolean; title: string; description?: string }>()
const emit = defineEmits<{ close: [] }>()

const dialog = ref<HTMLDialogElement | null>(null)
const titleId = useId()
let opener: HTMLElement | null = null

async function sync(open: boolean) {
  const el = dialog.value
  if (!el) return
  if (open && !el.open) {
    opener = document.activeElement as HTMLElement | null
    el.showModal?.()
    await nextTick()
    el.querySelector<HTMLElement>('input, textarea, [role="combobox"], button:not(.close)')?.focus()
  } else if (!open && el.open) {
    el.close()
    opener?.focus()
  }
}

watch(() => props.open, sync, { flush: 'post' })
onMounted(() => { if (props.open) void sync(true) })

function onCancel(e: Event) {
  // Escape: the parent decides, so its close handler runs.
  e.preventDefault()
  emit('close')
}

function onCloseClick() {
  emit('close')
}

function onBackdrop(e: MouseEvent) {
  if (e.target === dialog.value) emit('close')
}

onBeforeUnmount(() => { if (dialog.value?.open) dialog.value.close() })
</script>

<template>
  <dialog ref="dialog" class="gw-panel" :aria-labelledby="titleId" @cancel="onCancel" @click="onBackdrop">
    <div class="sheet">
      <header>
        <div>
          <h2 :id="titleId">{{ title }}</h2>
          <p v-if="description" class="description">{{ description }}</p>
        </div>
        <button type="button" class="btn ghost close" :aria-label="t('Close')" @click="onCloseClick">
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>
        </button>
      </header>
      <div class="body"><slot /></div>
      <footer v-if="$slots.footer"><slot name="footer" /></footer>
    </div>
  </dialog>
</template>

<style scoped>
.gw-panel {
  position: fixed; inset: 0 0 0 auto; width: min(480px, 100vw); max-width: 100vw; height: 100dvh; max-height: 100dvh;
  margin: 0; padding: 0; border: 0; border-left: 1px solid var(--border-strong);
  background: var(--ground); color: var(--text); box-shadow: var(--shadow-float);
}
/* the one dim scrim the side panel carries, per the direction: never a card or a page uses one */
.gw-panel::backdrop { background: rgba(0, 0, 0, 0.35); }
:root[data-theme="light"] .gw-panel::backdrop { background: rgba(20, 16, 8, 0.25); }
.gw-panel[open] { animation: slide-in var(--t-ui, 200ms) var(--ease-out, ease); }
@keyframes slide-in { from { transform: translateX(24px); opacity: 0; } }
.sheet { display: flex; flex-direction: column; height: 100%; }
header { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; padding: 24px; }
h2 { font-size: 20px; line-height: 26px; font-weight: 600; margin: 0 0 4px; }
.description { margin-top: 4px; color: var(--muted); font-size: 14px; }
.close {
  width: 28px; height: 28px; padding: 0; flex: none;
  border: 1px dashed var(--border-strong); border-radius: var(--radius-control); background: transparent; color: var(--muted);
}
.close:hover { color: var(--text); }
.close svg { width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; }
.body { flex: 1; overflow: auto; padding: 0 24px 24px; display: grid; align-content: start; gap: 16px; }
footer { display: flex; justify-content: flex-end; gap: 8px; padding: 16px 24px; border-top: 1px solid var(--border); }
@media (prefers-reduced-motion: reduce) { .gw-panel[open] { animation: none; } }
@media (max-width: 480px) {
  .gw-panel { border-left: 0; box-shadow: none; }
  .gw-panel::backdrop { background: var(--ground); }
  .close { width: 44px; height: 44px; }
}
</style>
