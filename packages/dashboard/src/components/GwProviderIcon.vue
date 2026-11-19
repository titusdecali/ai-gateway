<script setup lang="ts">
import { computed } from 'vue'
import { providerIcon, providerOf } from '../provider-icons'

// The provider's own mark beside its name, so a list of models reads by shape before it reads by
// text. `name` is a provider ("openai") or a model id ("openai/gpt-4.1"). A provider with no mark
// gets its first letter in the same box. The name is always printed next to it, so the icon is hidden
// from screen readers.
const props = defineProps<{ name: string }>()
const path = computed(() => providerIcon(props.name))
const letter = computed(() => (providerOf(props.name)[0] ?? '?').toUpperCase())
</script>

<template>
  <span class="provider-icon" aria-hidden="true">
    <svg v-if="path" viewBox="0 0 24 24"><path :d="path" /></svg>
    <span v-else class="letter">{{ letter }}</span>
  </span>
</template>

<style scoped>
.provider-icon { display: inline-grid; place-items: center; width: 20px; height: 20px; flex: none; border-radius: 4px; background: var(--raised); color: var(--text); vertical-align: -5px; }
.provider-icon svg { width: 12px; height: 12px; fill: currentColor; }
.letter { font-size: 11px; font-weight: 600; line-height: 1; }
</style>
