<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { api } from '../api'
import GwButton from '../components/GwButton.vue'
import GwShell from '../components/GwShell.vue'
import { count } from '../format'
import { t } from '../i18n'
import { pendingCount, tierName, type CatalogRow } from '../models-logic'
import { session } from '../session'
import { modelsTabsFor, pickTab } from '../tabs'
import { useLoad } from '../use-load'
import CatalogTab from './models/CatalogTab.vue'
import SyncTab from './models/SyncTab.vue'
import TiersTab from './models/TiersTab.vue'
import './models-access.css'

// Models. The screen's question: "Which model answers each tier?"
// The Tiers tab answers it. The first thing to do is often allow models that are not allowed yet, so
// their count sits in the title row and on the Catalog tab, and one click opens the catalog already
// filtered to them. The tab and the catalog filters live in the URL.
//
// Layout at 1440: the canvas is 1120px wide (1440 - 256 sidebar - 2 x 32). Every block spans it.
const route = useRoute()
const router = useRouter()
const role = computed(() => session.state?.user?.role ?? 'viewer')
const isAdmin = computed(() => role.value === 'admin')
const tabs = computed(() => modelsTabsFor(role.value))
const tab = computed(() => pickTab(tabs.value, route.query.tab))

const models = useLoad(() => api<{ models: CatalogRow[] }>('/models').then((r) => r.models))
const list = computed(() => models.data.value ?? [])
const pending = computed(() => pendingCount(list.value))
const active = computed(() => list.value.filter((m) => m.status === 'active').length)

// The tiers with no model, as the Tiers tab last reported them.
const emptyTiers = ref<string[]>([])
function onEmpty(tiers: string[]) { emptyTiers.value = tiers }

const finding = computed(() => {
  if (models.loading.value && !models.data.value) return ''
  if (models.error.value) return t('The model list did not load.')
  if (list.value.length === 0) return t('The model list is empty. Add a provider key under Access, then sync.')
  if (pending.value > 0) {
    return pending.value === 1
      ? t('{n} model is not allowed yet. No call uses it until it is allowed.', { n: count(pending.value) })
      : t('{n} models are not allowed yet. No call uses it until it is allowed.', { n: count(pending.value) })
  }
  if (emptyTiers.value.length > 0) {
    const names = emptyTiers.value.map(tierName).join(t(' and '))
    return emptyTiers.value.length === 1
      ? t('The {names} model choice has no model to call, so a call to it fails.', { names })
      : t('The {names} model choices have no model to call, so a call to them fails.', { names })
  }
  return active.value === 1
    ? t('{n} model allowed. Every call goes to one of them.', { n: count(active.value) })
    : t('{n} models allowed. Every call goes to one of them.', { n: count(active.value) })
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
        <TiersTab v-if="tab === 'tiers'" :models="list" :is-admin="isAdmin" @changed="onChanged" @empty="onEmpty" />
        <CatalogTab
          v-else-if="tab === 'catalog'" :models="list" :loading="models.loading.value && !models.data.value" :error="models.error.value"
          :is-admin="isAdmin" :status="status" :provider="provider" :q="q" @filter="onFilter" @changed="onChanged" @retry="onRetry"
        />
        <SyncTab v-else-if="tab === 'sync'" :is-admin="isAdmin" @changed="onChanged" />
      </div>
    </div>
  </GwShell>
</template>
