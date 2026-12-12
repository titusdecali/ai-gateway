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

// Closing plays the reverse of the open slide before the dialog actually closes, so the panel
// looks like it decided to leave rather than vanishing. `closing` drives the reverse transition;
// the native close() waits for a tracked timer rather than `transitionend`, which may never fire
// (reduced motion, a hidden tab). Reopening mid-close cancels the timer and drops `closing`, so
// the transition turns around from wherever the panel had got to.
const closing = ref(false)
let closeTimer: ReturnType<typeof setTimeout> | null = null

async function sync(open: boolean) {
  const el = dialog.value
  if (!el) return
  if (open) {
    if (closeTimer !== null) { clearTimeout(closeTimer); closeTimer = null }
    closing.value = false
    if (!el.open) {
      opener = document.activeElement as HTMLElement | null
      el.showModal?.()
      await nextTick()
      el.querySelector<HTMLElement>('input, textarea, [role="combobox"], button:not(.close)')?.focus()
    }
  } else if (el.open && closeTimer === null) {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      el.close()
      opener?.focus()
      return
    }
    closing.value = true
    // 180ms: --t-exit (Batch B lands this token in app.css). CSS below reads var(--t-exit, 180ms),
    // so it adopts the real token with no edit here once it lands.
    closeTimer = setTimeout(() => {
      closing.value = false
      closeTimer = null
      el.close()
      opener?.focus()
    }, 180)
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

onBeforeUnmount(() => {
  if (closeTimer !== null) clearTimeout(closeTimer)
  if (dialog.value?.open) dialog.value.close()
})
</script>

<template>
  <dialog ref="dialog" class="gw-panel" :class="{ closing }" :aria-labelledby="titleId" @cancel="onCancel" @click="onBackdrop">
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
/* Transitions, not keyframes: a reopen mid-close turns around from where the panel is instead
   of restarting the slide from the edge. @starting-style gives the open its first frame. */
.gw-panel[open] { transition: transform var(--t-ui, 200ms) var(--ease-out, ease), opacity var(--t-ui, 200ms) var(--ease-out, ease); }
@starting-style { .gw-panel[open] { transform: translateX(24px); opacity: 0; } }
/* exit: the open slide reversed, 20ms quicker — "already decided to leave." */
.gw-panel.closing {
  transform: translateX(24px); opacity: 0;
  transition: transform var(--t-exit, 180ms) var(--ease-out, ease), opacity var(--t-exit, 180ms) var(--ease-out, ease);
}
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
@media (prefers-reduced-motion: reduce) { .gw-panel[open], .gw-panel.closing { transition: none; } }
@media (max-width: 480px) {
  .gw-panel { border-left: 0; box-shadow: none; }
  .gw-panel::backdrop { background: var(--ground); }
  .close { width: 44px; height: 44px; }
}
</style>
