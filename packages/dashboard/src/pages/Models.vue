<script setup lang="ts">
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { api } from '../api'
import GwButton from '../components/GwButton.vue'
import GwShell from '../components/GwShell.vue'
import { count } from '../format'
import { t } from '../i18n'
import { pendingCount, TIER_NAMES, type CatalogRow } from '../models-logic'
import { session } from '../session'
import { modelsTabsFor, pickTab } from '../tabs'
import { useLoad } from '../use-load'
import KeysTab from './access/KeysTab.vue'
import CatalogTab from './models/CatalogTab.vue'
import TiersTab from './models/TiersTab.vue'
import './models-access.css'

// Models. The screen's question: "Which model answers each tier?"
// The Tiers tab answers it. The first thing to do is often allow models that are not allowed yet, so
// their count sits in the title row and on the Catalog tab, and one click opens the catalog already
// filtered to them. The tab and the catalog filters live in the URL.
// Provider keys are the third tab (admins only): they decide which models exist, so a rejected key
// on the Model list is one click from where it is replaced.
//
// Layout at 1440: the canvas is 1120px wide (1440 - 256 sidebar - 2 x 32). Every block spans it.
const route = useRoute()
const router = useRouter()
const role = computed(() => session.state?.user?.role ?? 'viewer')
const isAdmin = computed(() => role.value === 'admin')
const tabs = computed(() => modelsTabsFor(role.value))
// The old Updates tab was dropped; a bookmarked or shared ?tab=sync link lands on Model list, where
// its status line and controls moved to.
const askedTab = computed(() => (route.query.tab === 'sync' ? 'catalog' : route.query.tab))
const tab = computed(() => pickTab(tabs.value, askedTab.value))

const models = useLoad(() => api<{ models: CatalogRow[] }>('/models').then((r) => r.models))
const list = computed(() => models.data.value ?? [])
const pending = computed(() => pendingCount(list.value))
// The count of model choices is fixed by TIER_NAMES, not loaded from an API.
const tierCount = Object.keys(TIER_NAMES).length

const finding = computed(() => {
  if (tab.value === 'keys') return t('The keys the gateway uses to call providers. The gateway stores each one encrypted and never shows it again.')
  if (models.loading.value && !models.data.value) return ''
  if (models.error.value) return t('The model list did not load.')
  if (list.value.length === 0) return t('The model list is empty. Add a provider key on the Provider keys tab, then update the list.')
  if (pending.value > 0) {
    return pending.value === 1
      ? t('{n} model is not allowed yet. No call uses it until it is allowed.', { n: count(pending.value) })
      : t('{n} models are not allowed yet. No call uses it until it is allowed.', { n: count(pending.value) })
  }
  // A model choice with nothing to call (the Free choice, almost always) already has its own banner
  // and pill on the Tiers tab, so the subtitle does not repeat that alarm here.
  return t('{n} model choices. Each one picks from your allowed models.', { n: tierCount })
})

const q = computed(() => String(route.query.q ?? ''))
const status = computed(() => String(route.query.status ?? ''))
const provider = computed(() => String(route.query.provider ?? ''))

function go(query: Record<string, string | undefined>) {
  const next: Record<string, string> = {}
  for (const [k, v] of Object.entries(query)) if (v) next[k] = v
  void router.replace({ query: next })
}

function onTab(id: string) { go({ tab: id === tabs.value[0]?.id ? undefined : id }) }
function onReview() { go({ tab: 'catalog', status: 'pending' }) }
function onFilter(patch: { status?: string; provider?: string; q?: string }) {
  go({ tab: 'catalog', status: patch.status ?? status.value, provider: patch.provider ?? provider.value, q: patch.q ?? q.value })
}
function onChanged() { void models.reload() }
function onRetry() { void models.reload() }
</script>

<template>
  <GwShell>
    <div class="ma">
      <header class="title-row">
        <div>
          <h1>{{ t('Models') }}</h1>
          <p class="sub">{{ finding }}<span v-if="!finding" class="skeleton line" aria-hidden="true" /></p>
        </div>
        <GwButton v-if="isAdmin && pending > 0 && tab !== 'catalog'" variant="primary" @click="onReview">{{ t('Review {n} not allowed yet', { n: pending }) }}</GwButton>
        <GwButton v-else-if="isAdmin && pending > 0 && status !== 'pending'" variant="primary" @click="onReview">{{ t('Show {n} not allowed yet', { n: pending }) }}</GwButton>
      </header>

      <div class="tabs" role="tablist" :aria-label="t('Models')">
        <button
          v-for="tb in tabs" :key="tb.id" :id="`tab-${tb.id}`" type="button" role="tab" :aria-selected="tab === tb.id"
          :aria-controls="`panel-${tb.id}`" @click="onTab(tb.id)"
        >
          {{ t(tb.label) }}<span v-if="tb.id === 'catalog' && pending > 0" class="count" :aria-label="t('{n} not allowed yet', { n: pending })">{{ pending }}</span>
        </button>
      </div>

      <div :id="`panel-${tab}`" role="tabpanel" :aria-labelledby="`tab-${tab}`">
        <TiersTab v-if="tab === 'tiers'" :models="list" :is-admin="isAdmin" @changed="onChanged" />
        <CatalogTab
          v-else-if="tab === 'catalog'" :models="list" :loading="models.loading.value && !models.data.value" :error="models.error.value"
          :is-admin="isAdmin" :status="status" :provider="provider" :q="q" @filter="onFilter" @changed="onChanged" @retry="onRetry" @tab="onTab"
        />
        <KeysTab v-else-if="tab === 'keys'" />
      </div>
    </div>
  </GwShell>
</template>
