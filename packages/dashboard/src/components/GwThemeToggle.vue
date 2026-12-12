<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'
import { t } from '../i18n'
import { choice, setTheme, type ThemeChoice } from '../theme'

// The theme menu in the frame of every screen: System, Light or Dark. The icon shows the current
// choice. It is the only place to pick the theme.
const OPTIONS: { value: ThemeChoice; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
]

const open = ref(false)
const root = ref<HTMLElement | null>(null)

function onToggle() {
  open.value = !open.value
}

function onPick(value: ThemeChoice) {
  setTheme(value)
  open.value = false
}

function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape' && open.value) {
    open.value = false
    root.value?.querySelector<HTMLButtonElement>('.theme-toggle')?.focus()
  }
}

// A press anywhere else closes the menu.
function onOutside(e: PointerEvent) {
  if (root.value && !root.value.contains(e.target as Node)) open.value = false
}
watch(open, (v) => {
  if (v) document.addEventListener('pointerdown', onOutside)
  else document.removeEventListener('pointerdown', onOutside)
})
onBeforeUnmount(() => document.removeEventListener('pointerdown', onOutside))
</script>

<template>
  <span ref="root" class="theme-menu" @keydown="onKey">
    <button
      type="button" class="btn ghost theme-toggle" :aria-label="t('Theme')" :title="t('Theme')"
      aria-haspopup="menu" :aria-expanded="open" @click="onToggle"
    >
      <svg v-if="choice === 'light'" viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="2.75" />
        <path d="M8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1.05 1.05M11.55 11.55l1.05 1.05M3.4 12.6l1.05-1.05M11.55 4.45l1.05-1.05" />
      </svg>
      <svg v-else-if="choice === 'dark'" viewBox="0 0 16 16" aria-hidden="true">
        <path d="M13.5 9.6A5.75 5.75 0 0 1 6.4 2.5a5.75 5.75 0 1 0 7.1 7.1z" />
      </svg>
      <svg v-else viewBox="0 0 16 16" aria-hidden="true">
        <rect x="2" y="3" width="12" height="8" rx="1" />
        <path d="M6 13.5h4M8 11v2.5" />
      </svg>
    </button>
    <span class="menu" :class="{ open }" role="menu" :aria-label="t('Theme')">
      <button
        v-for="o in OPTIONS" :key="o.value" type="button" role="menuitemradio" class="item"
        :aria-checked="choice === o.value" @click="onPick(o.value)"
      >
        <svg class="tick" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" /></svg>
        {{ t(o.label) }}
      </button>
    </span>
  </span>
</template>

<style scoped>
.theme-menu { position: relative; display: inline-flex; flex: none; }
.theme-toggle { flex: none; width: 32px; height: 32px; padding: 0; color: var(--muted); }
.theme-toggle:hover, .theme-toggle[aria-expanded="true"] { color: var(--text); }
.theme-toggle svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.25; stroke-linecap: round; stroke-linejoin: round; }
.menu {
  position: absolute; top: calc(100% + 4px); right: 0; z-index: 20; display: grid; min-width: 140px; padding: 4px;
  border: 1px solid var(--border-strong); border-radius: var(--radius-control); background: var(--surface); box-shadow: var(--shadow-float);
  /* kept mounted (no v-if) so this retargets as a plain CSS transition instead of a remounting
     keyframe. Exit is quicker than enter (reuses --t-press); visibility flips at the end of the
     exit only, so the menu stays out of the tab order and hit-testing the instant it starts fading. */
  transform-origin: top right;
  transform: scale(0.97);
  opacity: 0;
  visibility: hidden;
  transition: transform var(--t-press) var(--ease-out), opacity var(--t-press) var(--ease-out), visibility 0s var(--t-press);
}
.menu.open {
  transform: scale(1);
  opacity: 1;
  visibility: visible;
  transition: transform 160ms var(--ease-out), opacity 160ms var(--ease-out), visibility 0s;
}
.item { display: flex; align-items: center; gap: 8px; height: 32px; padding: 0 10px 0 8px; border: 0; border-radius: 4px; background: none; color: var(--text); font: inherit; text-align: left; cursor: pointer; }
.item:hover, .item:focus-visible { background: var(--raised); }
.tick { width: 14px; height: 14px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; visibility: hidden; }
.item[aria-checked="true"] { font-weight: 600; }
.item[aria-checked="true"] .tick { visibility: visible; }
@media (max-width: 860px) {
  /* a thumb-sized target on a phone */
  .theme-toggle { width: 44px; height: 44px; }
  .item { height: 44px; }
}
</style>
