<script setup lang="ts">
import { t } from '../i18n'
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import GwShell from '../components/GwShell.vue'
import { session } from '../session'
import { accessTabsFor, pickTab } from '../tabs'
import KeysTab from './access/KeysTab.vue'
import NamespacesTab from './access/NamespacesTab.vue'
import PeopleTab from './access/PeopleTab.vue'
import TokensTab from './access/TokensTab.vue'
import './models-access.css'

// Access. The screen's question: "Who can call the gateway, and with which keys?"
// Access keys are what callers hold. Provider keys are what the gateway holds. Apps and people say
// who may use what. An admin sees four tabs. An engineer sees Access keys only, and makes keys
// inside their own grant. The tab is kept in the URL.
//
// Layout at 1440: the canvas is 1120px wide (1440 - 256 sidebar - 2 x 32). Every block spans it.
const route = useRoute()
const router = useRouter()
const role = computed(() => session.state?.user?.role ?? 'viewer')
const userId = computed(() => session.state?.user?.id ?? '')
const tabs = computed(() => accessTabsFor(role.value))
const tab = computed(() => pickTab(tabs.value, route.query.tab))

const SUB: Record<string, string> = {
  tokens: 'Every app or person that calls the gateway holds an access key. It can be limited to certain apps, to a model choice (how fast or smart), and to a spending limit.',
  keys: 'The keys the gateway uses to call providers. The gateway stores each one encrypted and never shows it again.',
  namespaces: 'An app is anything that uses AI through this gateway, such as a chat on your website or a script. Every call carries one.',
  people: 'Who signs in to this dashboard, and what each person may do.',
}

function onTab(id: string) {
  void router.replace({ query: id === tabs.value[0]?.id ? {} : { tab: id } })
}
</script>

<template>
  <GwShell>
    <div class="ma">
      <header class="title-row">
        <div>
          <h1>{{ t('Access') }}</h1>
          <p class="sub">{{ t(SUB[tab] ?? '') }}</p>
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
          <KeysTab v-else-if="tab === 'keys'" />
          <NamespacesTab v-else-if="tab === 'namespaces'" />
          <PeopleTab v-else-if="tab === 'people'" :user-id="userId" />
        </div>
      </template>
    </div>
  </GwShell>
</template>
