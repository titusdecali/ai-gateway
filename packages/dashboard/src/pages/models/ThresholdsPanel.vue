<script setup lang="ts">
import { ref, watch } from 'vue'
import { api, ApiError } from '../../api'
import GwButton from '../../components/GwButton.vue'
import GwField from '../../components/GwField.vue'
import GwPanel from '../../components/GwPanel.vue'
import { t } from '../../i18n'
import { thresholdsRequest, type Thresholds } from '../../models-logic'

// The three numbers that decide which models the speed tiers may use. Scores run from 0 to 100.
const props = defineProps<{ open: boolean; thresholds: Thresholds | null }>()
const emit = defineEmits<{ close: []; saved: [] }>()

const form = ref({ fastCheapMinSpeed: '', fastSmartMinSpeed: '', fastSmartMinQuality: '' })
const errors = ref<Partial<Record<keyof Thresholds, string>>>({})
const apiError = ref<ApiError | null>(null)
const busy = ref(false)
const saved = ref('')

watch(() => props.open, (open) => {
  if (!open) return
  const th = props.thresholds
  form.value = { fastCheapMinSpeed: String(th?.fastCheapMinSpeed ?? ''), fastSmartMinSpeed: String(th?.fastSmartMinSpeed ?? ''), fastSmartMinQuality: String(th?.fastSmartMinQuality ?? '') }
  errors.value = {}
  apiError.value = null
  saved.value = ''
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

function onClose() { emit('close') }
</script>

<template>
  <GwPanel :open="open" :title="t('Model choice thresholds')" :description="t('Scores run from 0 to 100. A model must reach the number to be used in the model choice.')" @close="onClose">
    <form class="panel-form" novalidate @submit.prevent="onSubmit">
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
  </GwPanel>
</template>
