<script setup lang="ts">
// The empty state of a block: the frame stays, with one sentence that says what to do next,
// and an optional action in the slot. Use the product's words ("No calls in this range").
defineProps<{ text: string }>()
</script>

<template>
  <div class="gw-empty empty">
    <p>{{ text }}</p>
    <div v-if="$slots.default" class="action"><slot /></div>
  </div>
</template>

<style scoped>
.gw-empty { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 8px 16px; min-height: 64px; }
</style>
