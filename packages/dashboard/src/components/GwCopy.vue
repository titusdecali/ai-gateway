<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue'
import { t } from '../i18n'

// A copy button. It says "Copied" for two seconds after a copy, and says why when the browser
// refuses (a page served over plain HTTP from another machine has no clipboard).
//   <GwCopy :text="token" label="Copy token" />
const props = withDefaults(defineProps<{ text: string; label?: string }>(), { label: 'Copy' })

// Long enough to see, short enough to copy again.
const COPIED_MS = 2000

const result = ref<'idle' | 'copied' | 'failed'>('idle')
let timer: ReturnType<typeof setTimeout> | undefined

async function onCopy() {
  try {
    await navigator.clipboard.writeText(props.text)
    result.value = 'copied'
  } catch {
    result.value = 'failed'
  }
  clearTimeout(timer)
  timer = setTimeout(() => { result.value = 'idle' }, COPIED_MS)
}

onBeforeUnmount(() => clearTimeout(timer))
</script>

<template>
  <button type="button" class="btn outline gw-copy" @click="onCopy">
    <span aria-live="polite">{{ result === 'copied' ? t('Copied') : result === 'failed' ? t('Select and copy by hand') : t(label) }}</span>
  </button>
</template>

<style scoped>
.gw-copy { height: 32px; padding: 0 10px; min-width: 64px; }
/* At least a 40px touch target on phone. See the council's setup-visual finding 4. */
@media (max-width: 640px) {
  .gw-copy { height: 40px; }
}
</style>
