<script setup lang="ts">
import { computed, useId } from 'vue'
import type { ApiError } from '../api'

// A labelled form field. The label sits above the control, the hint under it, and an error from
// the gateway (its message and fix) replaces the hint. The slot receives the id and the
// aria-describedby value to put on the control:
//   <GwField label="Email" v-slot="{ id, describedBy, invalid }">
//     <input :id="id" class="input" :aria-describedby="describedBy" :aria-invalid="invalid" />
//   </GwField>
const props = defineProps<{
  label: string
  hint?: string
  /** An ApiError, or a plain message. */
  error?: ApiError | string | null
}>()

const id = useId()
const noteId = `${id}-note`
const errorText = computed(() => {
  if (!props.error) return null
  if (typeof props.error === 'string') return { message: props.error, fix: '' }
  return { message: props.error.message, fix: props.error.fix }
})
const describedBy = computed(() => (errorText.value || props.hint ? noteId : undefined))
</script>

<template>
  <div class="field">
    <label :for="id">{{ label }}</label>
    <slot :id="id" :describedBy="describedBy" :invalid="errorText ? true : undefined" />
    <p v-if="errorText" :id="noteId" class="error" role="alert">
      {{ errorText.message }} <span v-if="errorText.fix" class="fix">{{ errorText.fix }}</span>
    </p>
    <p v-else-if="hint" :id="noteId" class="hint">{{ hint }}</p>
  </div>
</template>

<style scoped>
.field { gap: 8px; }
.hint { color: var(--muted); font-size: var(--fs-small); line-height: 18px; }
.error { color: var(--negative); font-size: var(--fs-small); line-height: 18px; }
.error .fix { color: var(--text); }
</style>
