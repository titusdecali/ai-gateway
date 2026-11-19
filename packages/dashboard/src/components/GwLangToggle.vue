<script setup lang="ts">
import { computed } from 'vue'
import { locale, toggleLocale } from '../i18n'

// One button in the frame of every screen, beside the theme button. It names the language a press
// gives, in that language: "한국어" while the page is English, "English" while it is Korean.
// So a person who cannot read the current language can still find their own.
const other = computed(() => (locale.value === 'en' ? { label: '한국어', lang: 'ko' } : { label: 'English', lang: 'en' }))

function onToggle() {
  toggleLocale()
}
</script>

<template>
  <button type="button" class="btn ghost lang-toggle" :lang="other.lang" @click="onToggle">{{ other.label }}</button>
</template>

<style scoped>
.lang-toggle { flex: none; height: 28px; padding: 0 8px; color: var(--muted); font-size: var(--fs-small); font-weight: 500; }
.lang-toggle:hover { color: var(--text); }
@media (max-width: 860px) {
  /* a thumb-sized target on a phone */
  .lang-toggle { height: 40px; padding: 0 10px; }
}
</style>
