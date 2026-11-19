<script setup lang="ts">
import { computed } from 'vue'
import { t } from '../i18n'
import { isDark, toggleTheme } from '../theme'

// One button in the frame of every screen that switches between light and dark.
// The icon shows the theme a press gives: a moon in light, a sun in dark.
// "Follow the system" stays in Settings.
const label = computed(() => t(isDark.value ? 'Switch to the light theme' : 'Switch to the dark theme'))

function onToggle() {
  toggleTheme()
}
</script>

<template>
  <button type="button" class="btn ghost theme-toggle" :aria-label="label" :title="label" @click="onToggle">
    <svg v-if="isDark" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="2.75" />
      <path d="M8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1.05 1.05M11.55 11.55l1.05 1.05M3.4 12.6l1.05-1.05M11.55 4.45l1.05-1.05" />
    </svg>
    <svg v-else viewBox="0 0 16 16" aria-hidden="true">
      <path d="M13.5 9.6A5.75 5.75 0 0 1 6.4 2.5a5.75 5.75 0 1 0 7.1 7.1z" />
    </svg>
  </button>
</template>

<style scoped>
.theme-toggle { flex: none; width: 32px; height: 32px; padding: 0; color: var(--muted); }
.theme-toggle:hover { color: var(--text); }
.theme-toggle svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.25; stroke-linecap: round; stroke-linejoin: round; }
@media (max-width: 860px) {
  /* a thumb-sized target on a phone */
  .theme-toggle { width: 40px; height: 40px; }
}
</style>
