<script setup lang="ts">
import { ref, watch } from 'vue'
import { api, ApiError, type Page, type ProviderKey } from '../../api'
import GwButton from '../../components/GwButton.vue'
import GwField from '../../components/GwField.vue'
import GwPanel from '../../components/GwPanel.vue'
import { t } from '../../i18n'
import { thresholdsRequest, type Thresholds } from '../../models-logic'

// The three numbers that decide which models the speed tiers may use, and the quality score feed,
// which used to sit on the old Updates tab. Both are about how scores and model choices work, so
// they share this one panel. Scores run from 0 to 100. Only an admin can change either.
const props = defineProps<{ open: boolean; thresholds: Thresholds | null; isAdmin: boolean }>()
const emit = defineEmits<{ close: []; saved: [] }>()

const form = ref({ fastCheapMinSpeed: '', fastSmartMinSpeed: '', fastSmartMinQuality: '' })
const errors = ref<Partial<Record<keyof Thresholds, string>>>({})
const apiError = ref<ApiError | null>(null)
const busy = ref(false)
const saved = ref('')

const feedOn = ref(false)
const feedAttribution = ref<string | null>(null)
const hasOpenRouterKey = ref(true)
const feedLoading = ref(false)
const feedBusy = ref(false)
const feedApiError = ref<ApiError | null>(null)
const feedMessage = ref('')

watch(() => props.open, async (open) => {
  if (!open) return
  const th = props.thresholds
  form.value = { fastCheapMinSpeed: String(th?.fastCheapMinSpeed ?? ''), fastSmartMinSpeed: String(th?.fastSmartMinSpeed ?? ''), fastSmartMinQuality: String(th?.fastSmartMinQuality ?? '') }
  errors.value = {}
  apiError.value = null
  saved.value = ''
  feedMessage.value = ''
  feedApiError.value = null
  feedLoading.value = true
  try {
    const s = await api<{ scoreFeed: string; scoreFeedAttribution: string | null }>('/sync')
    feedOn.value = (s.scoreFeed ?? 'off') !== 'off'
    feedAttribution.value = s.scoreFeedAttribution ?? null
    // Only an admin can toggle the feed, so only an admin needs the key list to know why it is blocked.
    if (props.isAdmin) {
      const keys = await api<Page<ProviderKey>>('/keys', { query: { limit: 200 } })
      hasOpenRouterKey.value = keys.items.some((k) => k.provider === 'openrouter' && (k.status === 'active' || k.status === 'draining'))
    }
  } catch (e) {
    if (e instanceof ApiError) feedApiError.value = e
  } finally {
    feedLoading.value = false
  }
})

async function onSubmit() {
  const r = thresholdsRequest(form.value)
  if (!r.ok) { errors.value = r.errors; return }
  errors.value = {}
  busy.value = true
  apiError.value = null
  try {
    await api('/tiers/thresholds', { method: 'PUT', body: r.body })
    saved.value = t('Saved. Fast and cheap needs speed {cheapSpeed}. Fast and smart needs speed {smartSpeed} and quality {smartQuality}.', { cheapSpeed: r.body.fastCheapMinSpeed, smartSpeed: r.body.fastSmartMinSpeed, smartQuality: r.body.fastSmartMinQuality })
    emit('saved')
  } catch (e) {
    if (e instanceof ApiError) apiError.value = e
    else throw e
  } finally {
    busy.value = false
  }
}

async function onFeed(e: Event) {
  const on = (e.target as HTMLInputElement).checked
  feedBusy.value = true
  feedMessage.value = ''
  feedApiError.value = null
  try {
    await api('/scores/feed', { method: 'PUT', body: { feed: on ? 'openrouter-benchmarks' : 'off' } })
    feedOn.value = on
    feedMessage.value = on ? t('On. The next model list update takes quality scores from the benchmark.') : t('Off. Quality scores go back to estimates at the next model list update.')
  } catch (err) {
    if (err instanceof ApiError) feedApiError.value = err
    else throw err
  } finally {
    feedBusy.value = false
  }
}

function onClose() { emit('close') }
</script>

<template>
  <GwPanel :open="open" :title="t('Model choice thresholds')" :description="t('Scores run from 0 to 100. A model must reach the number to be used in the model choice.')" @close="onClose">
    <section class="block">
      <p v-if="thresholds" class="muted num">
        {{ t('Fast and cheap uses models with speed {speed} or more (0 to 100, see the Model list tab), and takes the cheapest of them.', { speed: thresholds.fastCheapMinSpeed }) }}
        {{ t('Fast and smart needs speed {speed} and quality {quality}, and takes the best of them.', { speed: thresholds.fastSmartMinSpeed, quality: thresholds.fastSmartMinQuality }) }}
      </p>
      <p v-else class="muted"><span class="skeleton line" aria-hidden="true" /></p>

      <form v-if="isAdmin" class="panel-form" novalidate @submit.prevent="onSubmit">
        <GwField v-slot="{ id, describedBy }" :label="t('Fast and cheap: lowest speed')" :hint="t('Models slower than this are left out of Fast and cheap.')" :error="errors.fastCheapMinSpeed">
          <input :id="id" v-model="form.fastCheapMinSpeed" class="input num-input" inputmode="decimal" autocomplete="off" :aria-describedby="describedBy">
        </GwField>
        <GwField v-slot="{ id, describedBy }" :label="t('Fast and smart: lowest speed')" :hint="t('Models slower than this are left out of Fast and smart.')" :error="errors.fastSmartMinSpeed">
          <input :id="id" v-model="form.fastSmartMinSpeed" class="input num-input" inputmode="decimal" autocomplete="off" :aria-describedby="describedBy">
        </GwField>
        <GwField v-slot="{ id, describedBy }" :label="t('Fast and smart: lowest quality')" :hint="t('Models of lower quality are left out of Fast and smart.')" :error="errors.fastSmartMinQuality">
          <input :id="id" v-model="form.fastSmartMinQuality" class="input num-input" inputmode="decimal" autocomplete="off" :aria-describedby="describedBy">
        </GwField>
        <p v-if="apiError" class="form-error" role="alert">{{ apiError.message }} <span class="fix">{{ apiError.fix }}</span></p>
        <p class="saved" role="status" aria-live="polite">{{ saved }}</p>
        <div class="form-actions"><GwButton variant="primary" type="submit" :busy="busy">{{ t('Save thresholds') }}</GwButton></div>
      </form>
      <p v-else class="muted">{{ t('Only an admin can change these numbers.') }}</p>
    </section>

    <section class="block feed">
      <h3>{{ t('Quality scores') }}</h3>
      <label class="check-line feed-row">
        <input
          type="checkbox" class="switch" :checked="feedOn" :disabled="!isAdmin || feedBusy || !hasOpenRouterKey"
          :aria-label="t('Use the quality score feed')" @change="onFeed"
        >
        <span>
          <strong>{{ t('Take quality scores from a public benchmark') }}</strong>
          <span class="muted block-text">{{ t("Without it, scores are estimated from the price. An OpenRouter key is needed. Scores you set by hand are never replaced.") }}</span>
        </span>
      </label>
      <p v-if="isAdmin && !feedLoading && !hasOpenRouterKey" class="muted block-text">
        {{ t('No OpenRouter key yet.') }}
        <RouterLink class="card-link" :to="{ path: '/access', query: { tab: 'keys' } }">{{ t('Check it on the Provider keys tab') }}</RouterLink>
      </p>
      <p v-if="feedOn && feedAttribution" class="attribution">{{ feedAttribution }}</p>
      <p v-if="feedApiError" class="form-error" role="alert">{{ feedApiError.message }} <span class="fix">{{ feedApiError.fix }}</span></p>
      <p class="saved" role="status" aria-live="polite">{{ feedMessage }}</p>
    </section>
  </GwPanel>
</template>
