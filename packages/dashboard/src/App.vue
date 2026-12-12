<script setup lang="ts">
import { computed } from 'vue'
import GwToast from './components/GwToast.vue'
import { session } from './session'

// Pages a person opened stay in memory, so going back to one shows it at once. Each page then fetches
// newer data in the background (use-load.ts, onShow). Sign-in, setup and the terminal sign-in page are
// never kept: they hold one-time codes and passwords.
const NOT_KEPT = ['SignIn', 'Setup', 'CliApprove']
// Enough for every sidebar page; the oldest one is dropped past this.
const MAX_KEPT_PAGES = 10
// A new person (or signed out) starts with no kept pages, so nobody sees the last person's data.
const keepKey = computed(() => session.state?.user?.id ?? 'signed-out')
</script>

<template>
  <RouterView v-slot="{ Component, route }">
    <KeepAlive :key="keepKey" :exclude="NOT_KEPT" :max="MAX_KEPT_PAGES">
      <component :is="Component" :key="route.path" />
    </KeepAlive>
  </RouterView>
  <GwToast />
</template>
