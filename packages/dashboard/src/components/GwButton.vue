<script setup lang="ts">
// A button. One "primary" per screen, for the screen's main job. "secondary" is the grey fill,
// "outline" a white button with a border, "ghost" text only, "danger" a destructive action.
// While `busy` is true the button is disabled and says so to screen readers.
withDefaults(defineProps<{
  variant?: 'primary' | 'secondary' | 'outline' | 'ghost' | 'danger'
  type?: 'button' | 'submit'
  busy?: boolean
  disabled?: boolean
}>(), { variant: 'secondary', type: 'button', busy: false, disabled: false })
</script>

<template>
  <button
    :type="type"
    class="btn"
    :class="variant === 'secondary' ? null : variant"
    :disabled="disabled || busy"
    :aria-busy="busy || undefined"
  >
    <span v-if="busy" class="spinner" aria-hidden="true" />
    <slot />
  </button>
</template>

<style scoped>
.spinner { width: 12px; height: 12px; border-radius: 50%; border: 1.5px solid currentColor; border-right-color: transparent; animation: spin 700ms linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
</style>
