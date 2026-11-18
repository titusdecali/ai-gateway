<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { api, ApiError } from '../../api'
import GwButton from '../../components/GwButton.vue'
import GwField from '../../components/GwField.vue'
import GwPanel from '../../components/GwPanel.vue'
import GwSelect, { type GwOption } from '../../components/GwSelect.vue'
import { perMillion } from '../../format'
import { MAX_FALLBACKS, tierSettingRequest, type CatalogRow } from '../../models-logic'
import type { TierRow } from './TiersTab.vue'

// One tier: what it answers with now, and for an admin the pin and the fallbacks.
// A pin names the model the tier always tries first. Fallbacks are tried in order when it fails.
// Leave both empty and the gateway picks from the approved models by the tier's own rule.
const props = defineProps<{ tier: TierRow | null; namespace: string; models: CatalogRow[]; isAdmin: boolean }>()
const emit = defineEmits<{ close: []; saved: [] }>()

const NONE = ''
const pinned = ref<string>(NONE)
const fallback1 = ref<string>(NONE)
const fallback2 = ref<string>(NONE)
const busy = ref(false)
const error = ref<ApiError | string | null>(null)
const saved = ref('')

watch(() => props.tier, (t) => {
  if (!t) return
  pinned.value = t.setting?.pinnedModel ?? NONE
  fallback1.value = t.setting?.fallbackModels[0] ?? NONE
  fallback2.value = t.setting?.fallbackModels[1] ?? NONE
  error.value = null
  saved.value = ''
})

// The free tier takes free models only. The gateway refuses any other.
const choices = computed<GwOption[]>(() => {
  const free = props.tier?.tier === 'free'
  return [
    { value: NONE, label: 'None' },
    ...props.models.filter((m) => m.status === 'active' && (!free || m.isFree)).map((m) => ({
      value: m.id, label: m.id, hint: m.isFree ? 'Free' : `${perMillion(m.inputPrice)} in, ${perMillion(m.outputPrice)} out`,
    })),
  ]
})
const pinChoices = computed<GwOption[]>(() => choices.value.map((o) => (o.value === NONE ? { ...o, label: 'No pin. The gateway picks.' } : o)))

const nsLabel = computed(() => (props.namespace === '*' ? 'all namespaces' : props.namespace))

async function onSubmit() {
  if (!props.tier) return
  const r = tierSettingRequest({
    namespace: props.namespace, tier: props.tier.tier, pinned: pinned.value || null,
    fallbacks: [fallback1.value, fallback2.value].filter(Boolean),
  })
  if (!r.ok) { error.value = r.error; return }
  busy.value = true
  error.value = null
  try {
    await api('/tiers/setting', { method: 'PUT', body: r.body })
    saved.value = r.body.pinnedModel
      ? `Saved. ${props.tier.tier} now tries ${r.body.pinnedModel} first${r.body.fallbackModels.length ? `, then ${r.body.fallbackModels.join(', ')}` : ''}.`
      : r.body.fallbackModels.length ? `Saved. ${props.tier.tier} falls back to ${r.body.fallbackModels.join(', ')}.` : `Saved. ${props.tier.tier} is automatic again.`
    emit('saved')
  } catch (e) {
    if (e instanceof ApiError) error.value = e
    else throw e
  } finally {
    busy.value = false
  }
}

function onClear() {
  pinned.value = NONE
  fallback1.value = NONE
  fallback2.value = NONE
  void onSubmit()
}
function onClose() { emit('close') }
</script>

<template>
  <GwPanel
    :open="tier !== null" :title="tier ? `Tier ${tier.tier}` : ''"
    :description="`For ${nsLabel}. ${MAX_FALLBACKS} fallbacks at most.`" @close="onClose"
  >
    <template v-if="tier">
      <dl class="facts">
        <div><dt>Answers with now</dt><dd class="mono">{{ tier.plan[0]?.id ?? 'No model' }}</dd></div>
        <div v-if="tier.plan[0]"><dt>Quality and speed</dt><dd class="num">{{ tier.plan[0].quality }} and {{ tier.plan[0].speed }}</dd></div>
      </dl>

      <form v-if="isAdmin" class="panel-form" novalidate @submit.prevent="onSubmit">
        <GwField v-slot="{ id }" label="Pinned model" hint="The tier always tries this model first.">
          <GwSelect :id="id" v-model="pinned" :options="pinChoices" />
        </GwField>
        <GwField v-slot="{ id }" label="First fallback" hint="Tried when the first choice fails.">
          <GwSelect :id="id" v-model="fallback1" :options="choices" />
        </GwField>
        <GwField v-slot="{ id }" label="Second fallback">
          <GwSelect :id="id" v-model="fallback2" :options="choices" />
        </GwField>
        <p v-if="error" class="form-error" role="alert">
          <template v-if="typeof error === 'string'">{{ error }}</template>
          <template v-else>{{ error.message }} <span class="fix">{{ error.fix }}</span></template>
        </p>
        <p class="saved" role="status" aria-live="polite">{{ saved }}</p>
        <div class="form-actions">
          <GwButton variant="primary" type="submit" :busy="busy">Save</GwButton>
          <GwButton v-if="tier.setting" variant="ghost" :disabled="busy" @click="onClear">Back to automatic</GwButton>
        </div>
      </form>
      <p v-else class="muted">Only an admin can pin a model or change the fallbacks.</p>
    </template>
  </GwPanel>
</template>
