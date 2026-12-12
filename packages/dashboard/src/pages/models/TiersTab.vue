<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { api, type Page, type Namespace } from '../../api'
import GwField from '../../components/GwField.vue'
import GwSelect, { type GwOption } from '../../components/GwSelect.vue'
import GwTable, { type GwColumn } from '../../components/GwTable.vue'
import { DASH } from '../../format'
import { t } from '../../i18n'
import { idParts, pendingCount, TIER_NOTE, tierName, type CatalogRow, type Thresholds } from '../../models-logic'
import { useLoad } from '../../use-load'
import ThresholdsPanel from './ThresholdsPanel.vue'
import TierPanel from './TierPanel.vue'

// Tiers: which model answers each tier now, and what it falls back to.
// The pick and the fallbacks come from the gateway's own plan for the tier (cheapest, fastest, and
// so on, from the allowed models), or from a pin an admin set. An engineer reads this and cannot change it.
const props = defineProps<{ models: CatalogRow[]; isAdmin: boolean }>()
const emit = defineEmits<{ changed: [] }>()

export interface PlanModel { id: string; provider: string; quality: number; speed: number; inputPrice: number; outputPrice: number }
export interface TierRow {
  tier: string
  plan: PlanModel[]
  setting: { pinnedModel: string | null; fallbackModels: string[]; updatedAt: number } | null
}
interface TiersAnswer { namespace: string; thresholds: Thresholds; tiers: TierRow[] }

const GLOBAL = '*'
const namespace = ref(GLOBAL)
const namespaces = useLoad(() => (props.isAdmin ? api<Page<Namespace>>('/namespaces', { query: { limit: 200 } }) : Promise.resolve({ items: [], nextCursor: null } as Page<Namespace>)))
const answer = useLoad(() => api<TiersAnswer>('/tiers', { query: { namespace: namespace.value } }))
watch(namespace, () => { void answer.reload() })

const namespaceOptions = computed<GwOption[]>(() => [
  { value: GLOBAL, label: t('All apps (the default)') },
  ...(namespaces.data.value?.items ?? []).map((n) => ({ value: n.name, label: n.name })),
])

const rows = computed(() => answer.data.value?.tiers ?? [])

const columns = computed<GwColumn<TierRow>[]>(() => [
  { key: 'tier', label: t('Model choice'), phone: 'main', width: '22%' },
  { key: 'plan', label: t('Answers with'), phone: 'main' },
  { key: 'fallbacks', label: t('Then backs up to'), format: (r) => thenText(r) },
  { key: 'act', label: '', width: '72px' },
])

/** True when an admin pinned a model or set custom backups. Automatic is the normal state, so
 * only a row a person changed by hand gets a tag. */
function setByHand(r: TierRow): boolean { return !!(r.setting?.pinnedModel || r.setting?.fallbackModels.length) }

function thenText(r: TierRow): string {
  const rest = r.plan.slice(1)
  if (rest.length === 0) return DASH
  const shown = rest.slice(0, 2).map((m) => m.id).join(', ')
  return rest.length > 2 ? t('{list} +{n}', { list: shown, n: rest.length - 2 }) : shown
}

// The phone's second line. Each part is kept whole, so a long model name wraps to the next line and never widens the table.
function phoneSub(r: TierRow): string[] {
  const rest = r.plan.slice(1, 3).map((m) => m.id)
  return rest.length === 0 ? [t('No backup')] : [t('Then {model}', { model: rest[0] ?? '' }), ...rest.slice(1)]
}

const editing = ref<TierRow | null>(null)
const thresholdsOpen = ref(false)

function onSelect(row: TierRow) { editing.value = row }
function onEditClose() { editing.value = null }
function onSaved() { void answer.reload(); emit('changed') }
function onThresholdsOpen() { thresholdsOpen.value = true }
function onThresholdsClose() { thresholdsOpen.value = false }
function onThresholdsSaved() { void answer.reload(); emit('changed') }
function onRetry() { void answer.reload() }

const noModel = computed(() => rows.value.filter((r) => r.plan.length === 0).length)
/** True when allowing a model could fix it: some model waits to be allowed. Else the link would open an empty list. */
const someWaiting = computed(() => pendingCount(props.models) > 0)
/** Only Free has nothing to call and nothing waits: no free model exists on the list at all. */
const onlyFreeMissing = computed(() => noModel.value === 1 && rows.value.some((r) => r.tier === 'free' && r.plan.length === 0))
</script>

<template>
  <section :aria-label="t('Model choice')">
    <div class="tools">
      <div v-if="isAdmin" class="tool-field">
        <label id="tiers-ns">{{ t('Showing') }}</label>
        <GwSelect v-model="namespace" :options="namespaceOptions" aria-labelledby="tiers-ns" />
      </div>
      <p v-else class="muted tool-note">{{ t('The default for all apps. Only an admin can change a model choice.') }}</p>
    </div>

    <p class="muted intro">{{ t('A model choice is a quality and cost level. Your apps ask for a model choice, and the gateway picks the best allowed model that fits it.') }}</p>

    <p v-if="noModel > 0 && !answer.loading.value" class="callout no-model" role="status">
      <span v-if="onlyFreeMissing && models.length > 0 && !someWaiting">{{ t('No free model is on your model list, so apps that ask for Free get an error.') }}</span>
      <span v-else>{{ noModel === 1
        ? t('{n} model choice has no model to call. A call to it fails until a model is allowed or a key is added.', { n: noModel })
        : t('{n} model choices have no model to call. A call to them fails until a model is allowed or a key is added.', { n: noModel }) }}</span>
      <RouterLink v-if="isAdmin && models.length === 0" class="card-link" :to="{ path: '/models', query: { tab: 'keys' } }">{{ t('Add a provider key') }}</RouterLink>
      <RouterLink v-else-if="isAdmin && someWaiting" class="card-link" :to="{ path: '/models', query: { tab: 'catalog', status: 'pending' } }">{{ t('Review models not yet allowed') }}</RouterLink>
    </p>

    <div class="tiers-table">
      <GwTable
        :columns="columns" :rows="rows" row-key="tier" :loading="answer.loading.value" :error="answer.error.value"
        :caption="t('Model choices and the model each one answers with')" selectable :empty-text="t('No model choices to show.')" :loading-rows="5"
        :phone-sub="phoneSub"
        @select="onSelect" @retry="onRetry"
      >
        <template #cell-tier="{ row }">
          <span class="tier-name">{{ tierName(row.tier) }}<span v-if="setByHand(row)" class="by-hand">{{ t('Set by hand') }}</span></span>
          <span class="tier-note">{{ t(TIER_NOTE[row.tier] ?? '') }}</span>
        </template>
        <template #cell-plan="{ row }">
          <span v-if="row.plan[0]" class="chain"><span class="dot on" aria-hidden="true" /><span class="mono"><template v-for="part in idParts(row.plan[0].id)" :key="part">{{ part }}<wbr></template></span></span>
          <span v-else class="pill warn">{{ t('No model') }}</span>
        </template>
        <template #cell-fallbacks="{ row }">
          <span v-if="row.plan.length > 1" class="chain muted">
            <span class="dot off" aria-hidden="true" /><span class="mono">{{ thenText(row) }}</span>
          </span>
          <span v-else class="dash">{{ DASH }}</span>
        </template>
        <template #cell-act="{ row }">
          <button type="button" class="card-link" @click.stop="onSelect(row)">{{ isAdmin ? t('Edit') : t('View') }}</button>
        </template>
      </GwTable>
    </div>

    <p class="muted foot-note">
      <button type="button" class="card-link" :disabled="!answer.data.value" @click="onThresholdsOpen">{{ t('How Fast and cheap and Fast and smart pick a model') }}</button>
    </p>

    <TierPanel :tier="editing" :namespace="namespace" :models="models" :is-admin="isAdmin" @close="onEditClose" @saved="onSaved" />
    <ThresholdsPanel :open="thresholdsOpen" :thresholds="answer.data.value?.thresholds ?? null" :is-admin="isAdmin" @close="onThresholdsClose" @saved="onThresholdsSaved" />
  </section>
</template>
