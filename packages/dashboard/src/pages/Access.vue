<script setup lang="ts">
import { t } from '../i18n'
import { computed, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import GwShell from '../components/GwShell.vue'
import { session } from '../session'
import { accessTabsFor, pickTab } from '../tabs'
import NamespacesTab from './access/NamespacesTab.vue'
import PeopleTab from './access/PeopleTab.vue'
import TokensTab from './access/TokensTab.vue'
import './models-access.css'

// Access. The screen's question: "Who and what can use this gateway?"
// Access keys are what callers hold. Apps and people say who may use what. Provider keys, what the
// gateway itself holds, live on the Models page. An admin sees three tabs. An engineer sees Access
// keys only, and makes keys inside their own grant. The tab is kept in the URL.
//
// Layout at 1440: the canvas is 1120px wide (1440 - 256 sidebar - 2 x 32). Every block spans it.
const route = useRoute()
const router = useRouter()
const role = computed(() => session.state?.user?.role ?? 'viewer')
const userId = computed(() => session.state?.user?.id ?? '')
const tabs = computed(() => accessTabsFor(role.value).filter((tb) => tb.id !== 'keys'))
const tab = computed(() => pickTab(tabs.value, route.query.tab))

// Provider keys moved to the Models page. An old link or bookmark still lands on them.
watch(() => route.query.tab, (asked) => {
  if (asked === 'keys') void router.replace({ path: '/models', query: { tab: 'keys' } })
}, { immediate: true })

function onTab(id: string) {
  void router.replace({ query: id === tabs.value[0]?.id ? {} : { tab: id } })
}
</script>

<template>
  <GwShell>
    <div class="ma">
      <header class="title-row">
        <div>
          <div class="kicker">AI Gateway · {{ t('Set up') }}</div>
          <h1 class="page-title">{{ t('Access') }}</h1>
          <p class="sub">{{ t('Who and what can use this gateway.') }}</p>
        </div>
      </header>

      <p v-if="tabs.length === 0" class="notice" role="status">{{ t('Your role cannot open this page. Ask an admin for the engineer role.') }}</p>
      <template v-else>
        <div v-if="tabs.length > 1" class="tabs" role="tablist" :aria-label="t('Access')">
          <button
            v-for="tb in tabs" :key="tb.id" :id="`tab-${tb.id}`" type="button" role="tab" :aria-selected="tab === tb.id"
            :aria-controls="`panel-${tb.id}`" @click="onTab(tb.id)"
          >{{ t(tb.label) }}</button>
        </div>
        <div :id="`panel-${tab}`" role="tabpanel" :aria-labelledby="`tab-${tab}`">
          <TokensTab v-if="tab === 'tokens'" :role="role" :user-id="userId" />
          <NamespacesTab v-else-if="tab === 'namespaces'" />
          <PeopleTab v-else-if="tab === 'people'" :user-id="userId" />
        </div>
      </template>
    </div>
  </GwShell>
</template>
