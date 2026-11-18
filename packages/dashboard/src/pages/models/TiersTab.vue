<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { api, type Page, type Namespace } from '../../api'
import GwButton from '../../components/GwButton.vue'
import GwField from '../../components/GwField.vue'
import GwSelect, { type GwOption } from '../../components/GwSelect.vue'
import GwTable, { type GwColumn } from '../../components/GwTable.vue'
import { DASH } from '../../format'
import { idParts, type CatalogRow, type Thresholds } from '../../models-logic'
import { useLoad } from '../../use-load'
import ThresholdsPanel from './ThresholdsPanel.vue'
import TierPanel from './TierPanel.vue'

// Tiers: which model answers each tier now, and what it falls back to.
// The pick and the fallbacks come from the gateway's own plan for the tier (cheapest, fastest, and
// so on, from the approved models), or from a pin an admin set. An engineer reads this and cannot change it.
const props = defineProps<{ models: CatalogRow[]; isAdmin: boolean }>()
const emit = defineEmits<{ changed: []; empty: [tiers: string[]] }>()

export interface PlanModel { id: string; provider: string; quality: number; speed: number; inputPrice: number; outputPrice: number }
export interface TierRow {
  tier: string
  plan: PlanModel[]
  setting: { pinnedModel: string | null; fallbackModels: string[]; updatedAt: number } | null
}
interface TiersAnswer { namespace: string; thresholds: Thresholds; tiers: TierRow[] }

// What each tier is for, in the words the gateway's routing uses.
const TIER_NOTE: Record<string, string> = {
  free: 'Free models only',
  cheapest: 'Lowest price first',
  'fast-cheap': 'Fast, and the cheapest of those',
  'fast-smart': 'Fast, and the best of those',
  smartest: 'Highest quality first',
}

const GLOBAL = '*'
const namespace = ref(GLOBAL)
const namespaces = useLoad(() => (props.isAdmin ? api<Page<Namespace>>('/namespaces', { query: { limit: 200 } }) : Promise.resolve({ items: [], nextCursor: null } as Page<Namespace>)))
const answer = useLoad(() => api<TiersAnswer>('/tiers', { query: { namespace: namespace.value } }))
watch(namespace, () => { void answer.reload() })
// The page title says which tiers have no model, so the finding is read first.
watch(() => answer.data.value, (a) => { if (a && namespace.value === GLOBAL) emit('empty', a.tiers.filter((t) => t.plan.length === 0).map((t) => t.tier)) })

const namespaceOptions = computed<GwOption[]>(() => [
  { value: GLOBAL, label: 'All namespaces (the default)' },
  ...(namespaces.data.value?.items ?? []).map((n) => ({ value: n.name, label: n.name })),
])

const rows = computed(() => answer.data.value?.tiers ?? [])

const columns: GwColumn<TierRow>[] = [
  { key: 'tier', label: 'Tier', phone: 'main', width: '22%' },
  { key: 'plan', label: 'Answers with', phone: 'main' },
  { key: 'fallbacks', label: 'Then falls back to', format: (r) => thenText(r) },
  { key: 'setting', label: 'Set by', format: (r) => (r.setting?.pinnedModel ? 'Pinned' : r.setting?.fallbackModels.length ? 'Custom fallbacks' : 'Automatic') },
  { key: 'act', label: '', width: '72px' },
]

function thenText(r: TierRow): string {
  const rest = r.plan.slice(1)
  if (rest.length === 0) return DASH
  const shown = rest.slice(0, 2).map((m) => m.id).join(', ')
  return rest.length > 2 ? `${shown} +${rest.length - 2}` : shown
}

// The phone's second line. Each part is kept whole, so a long model name wraps to the next line and never widens the table.
function phoneSub(r: TierRow): string[] {
  const rest = r.plan.slice(1, 3).map((m) => m.id)
  return rest.length === 0 ? ['No fallback'] : [`Then ${rest[0]}`, ...rest.slice(1)]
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
</script>

<template>
  <section aria-label="Tiers">
    <div class="tools">
      <div v-if="isAdmin" class="tool-field">
        <label id="tiers-ns">Showing</label>
        <GwSelect v-model="namespace" :options="namespaceOptions" aria-labelledby="tiers-ns" />
      </div>
      <p v-else class="muted tool-note">The default for all namespaces. Only an admin can change a tier.</p>
    </div>

    <p v-if="noModel > 0 && !answer.loading.value" class="notice" role="status">
      {{ noModel }} {{ noModel === 1 ? 'tier has' : 'tiers have' }} no model to call. A call to {{ noModel === 1 ? 'it' : 'them' }} fails until a model is approved or a key is added.
      <RouterLink v-if="isAdmin && models.length === 0" class="notice-link" :to="{ path: '/access', query: { tab: 'keys' } }">Add a provider key</RouterLink>
    </p>

    <GwTable
      :columns="columns" :rows="rows" row-key="tier" :loading="answer.loading.value" :error="answer.error.value"
      caption="Tiers and the model each one answers with" selectable empty-text="No tiers to show." :loading-rows="5"
      :phone-sub="phoneSub"
      @select="onSelect" @retry="onRetry"
    >
      <template #cell-tier="{ row }">
        <span class="tier-name">{{ row.tier }}</span>
        <span class="tier-note">{{ TIER_NOTE[row.tier] }}</span>
      </template>
      <template #cell-plan="{ row }">
        <span v-if="row.plan[0]" class="chain"><span class="dot on" aria-hidden="true" /><span class="mono"><template v-for="part in idParts(row.plan[0].id)" :key="part">{{ part }}<wbr></template></span></span>
        <span v-else class="pill warn">No model</span>
      </template>
      <template #cell-fallbacks="{ row }">
        <span v-if="row.plan.length > 1" class="chain muted">
          <span class="dot off" aria-hidden="true" /><span class="mono">{{ thenText(row) }}</span>
        </span>
        <span v-else class="dash">{{ DASH }}</span>
      </template>
      <template #cell-setting="{ row }">
        <!-- Only a change an admin made is marked. Automatic is the normal state, so it stays quiet. -->
        <span v-if="row.setting?.pinnedModel" class="pill pos">Pinned</span>
        <span v-else-if="row.setting?.fallbackModels.length" class="pill">Custom fallbacks</span>
        <span v-else class="muted">Automatic</span>
      </template>
      <template #cell-act="{ row }">
        <button type="button" class="card-link" @click.stop="onSelect(row)">{{ isAdmin ? 'Edit' : 'View' }}</button>
      </template>
    </GwTable>

    <div class="panel thresholds">
      <div class="thresholds-text">
        <h2 class="block-title">How the speed tiers choose</h2>
        <p v-if="answer.data.value" class="num">
          fast-cheap uses models with speed {{ answer.data.value.thresholds.fastCheapMinSpeed }} or more, and takes the cheapest of them.
          fast-smart needs speed {{ answer.data.value.thresholds.fastSmartMinSpeed }} and quality {{ answer.data.value.thresholds.fastSmartMinQuality }}, and takes the best of them.
        </p>
        <p v-else class="muted"><span class="skeleton line" aria-hidden="true" /></p>
      </div>
      <GwButton v-if="isAdmin" variant="outline" :disabled="!answer.data.value" @click="onThresholdsOpen">Change thresholds</GwButton>
    </div>

    <TierPanel :tier="editing" :namespace="namespace" :models="models" :is-admin="isAdmin" @close="onEditClose" @saved="onSaved" />
    <ThresholdsPanel :open="thresholdsOpen" :thresholds="answer.data.value?.thresholds ?? null" @close="onThresholdsClose" @saved="onThresholdsSaved" />
  </section>
</template>
