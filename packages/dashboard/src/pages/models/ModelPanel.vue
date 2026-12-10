<script setup lang="ts">
import { ref, watch } from 'vue'
import { api, ApiError } from '../../api'
import GwButton from '../../components/GwButton.vue'
import GwField from '../../components/GwField.vue'
import GwPanel from '../../components/GwPanel.vue'
import { count, DASH, perMillion } from '../../format'
import { t } from '../../i18n'
import { priceRequest, type CatalogRow } from '../../models-logic'

// One model. Three separate saves, each with its own result line: the status (allow or send back),
// the scores (quality and speed, 0 to 100), and the price. An engineer sees the same facts and no controls.
const props = defineProps<{ model: CatalogRow | null; open: boolean; isAdmin: boolean }>()
const emit = defineEmits<{ close: []; saved: [] }>()

// English text, shown through t() where it is rendered.
const SOURCE_TEXT: Record<string, string> = { admin: 'set by you', feed: 'from the score feed', estimated: 'estimated from the price' }
const PRICE_SOURCE_TEXT: Record<string, string> = { admin: 'Set by you', provider: "From the provider's list", openrouter: "From OpenRouter's public list", none: 'No price known' }

const sourceText = (s: string) => t(SOURCE_TEXT[s] ?? s)
const priceSourceText = (s: string) => t(PRICE_SOURCE_TEXT[s] ?? s)

const STATUS_LABEL: Record<string, string> = { active: 'Active', pending: 'Not allowed', retired: 'Retired' }
const statusLabel = (s: string) => t(STATUS_LABEL[s] ?? s)

const quality = ref('')
const speed = ref('')
const input = ref('')
const output = ref('')
const cached = ref('')
const priceErrors = ref<Partial<Record<'input' | 'output' | 'cached', string>>>({})
const priceWarning = ref<string | null>(null)
const busy = ref<'status' | 'scores' | 'price' | null>(null)
const result = ref<Record<'status' | 'scores' | 'price', string>>({ status: '', scores: '', price: '' })
const errors = ref<Record<'status' | 'scores' | 'price', ApiError | null>>({ status: null, scores: null, price: null })

// Two sources, so a reload of the same model (after a save) does not clear the result lines.
watch([() => props.model?.id, () => props.open], () => {
  const m = props.model
  if (!m) return
  quality.value = String(m.quality)
  speed.value = String(m.speed)
  input.value = String(m.inputPrice)
  output.value = String(m.outputPrice)
  cached.value = m.cachedInputPrice === null ? '' : String(m.cachedInputPrice)
  priceErrors.value = {}
  priceWarning.value = null
  result.value = { status: '', scores: '', price: '' }
  errors.value = { status: null, scores: null, price: null }
})

const base = () => `/models/${props.model!.id.split('/').map(encodeURIComponent).join('/')}`

async function run(part: 'status' | 'scores' | 'price', job: () => Promise<string>) {
  busy.value = part
  errors.value[part] = null
  result.value[part] = ''
  try {
    result.value[part] = await job()
    emit('saved')
  } catch (e) {
    if (e instanceof ApiError) errors.value[part] = e
    else throw e
  } finally {
    busy.value = null
  }
}

function onSetStatus(status: 'active' | 'pending') {
  return run('status', async () => {
    await api(`${base()}/status`, { body: { status } })
    return status === 'active' ? t('Allowed. Calls can use this model now.') : t('Sent back to not allowed. No call uses it until it is allowed again.')
  })
}

function score(text: string): number | null | undefined {
  const v = text.trim()
  if (v === '') return null
  return /^\d+(\.\d+)?$/.test(v) ? Number(v) : undefined
}

function onSaveScores() {
  const q = score(quality.value)
  const s = score(speed.value)
  if (q === undefined || s === undefined) {
    errors.value.scores = new ApiError(400, 'invalid_input', t('A score is a number from 0 to 100, or empty to use the estimate.'), t('Check the quality and speed fields.'))
    return
  }
  return run('scores', async () => {
    await api(`${base()}/scores`, { body: { quality: q, speed: s } })
    return t('Saved the scores. An empty field uses the estimate again.')
  })
}

function onSavePrice() {
  const r = priceRequest({ input: input.value, output: output.value, cached: cached.value })
  if (!r.ok) { priceErrors.value = r.errors; return }
  priceErrors.value = {}
  priceWarning.value = r.warning
  return run('price', async () => {
    const answer = await api<{ ok: boolean; warning?: string }>(`${base()}/price`, { body: r.body })
    return answer.warning ?? t('Saved the price.')
  })
}

function onClose() { emit('close') }
</script>

<template>
  <GwPanel :open="open && model !== null" :title="model?.id ?? ''" :description="model ? t('{provider}, {n} tokens of context', { provider: model.provider, n: count(model.contextWindow) }) : ''" @close="onClose">
    <template v-if="model">
      <p v-if="model.blockedByCap" class="notice" role="status">{{ t("A spending limit has stopped this model's provider or this model. Calls skip it until the spending limit resets.") }}</p>

      <section class="block" aria-labelledby="m-status">
        <h3 id="m-status">{{ t('Status') }}</h3>
        <p><span class="pill" :class="{ pos: model.status === 'active', warn: model.status === 'pending' }">{{ statusLabel(model.status) }}</span>
          <span class="muted"> {{ model.status === 'pending' ? t('Not allowed yet. No call can use it yet.') : model.status === 'active' ? t('Calls can use it.') : t('The provider no longer lists it.') }}</span></p>
        <div v-if="isAdmin && model.status !== 'retired'" class="form-actions">
          <GwButton v-if="model.status === 'pending'" variant="primary" :busy="busy === 'status'" @click="onSetStatus('active')">{{ t('Allow') }}</GwButton>
          <GwButton v-else variant="outline" :busy="busy === 'status'" @click="onSetStatus('pending')">{{ t('Send back to not allowed') }}</GwButton>
        </div>
        <p v-if="errors.status" class="form-error" role="alert">{{ errors.status.message }} <span class="fix">{{ errors.status.fix }}</span></p>
        <p class="saved" role="status" aria-live="polite">{{ result.status }}</p>
      </section>

      <section class="block" aria-labelledby="m-scores">
        <h3 id="m-scores">{{ t('Scores') }}</h3>
        <p class="muted">{{ t('Quality is {source}.', { source: sourceText(model.qualitySource) }) }} {{ t('Speed is {source}.', { source: sourceText(model.speedSource) }) }}</p>
        <form v-if="isAdmin" class="panel-form" novalidate @submit.prevent="onSaveScores">
          <div class="field-pair">
            <GwField v-slot="{ id, describedBy }" :label="t('Quality')" :hint="t('0 to 100. Empty uses the estimate.')">
              <input :id="id" v-model="quality" class="input num-input" inputmode="decimal" autocomplete="off" :aria-describedby="describedBy">
            </GwField>
            <GwField v-slot="{ id, describedBy }" :label="t('Speed')" :hint="t('0 to 100. Empty uses the estimate.')">
              <input :id="id" v-model="speed" class="input num-input" inputmode="decimal" autocomplete="off" :aria-describedby="describedBy">
            </GwField>
          </div>
          <p v-if="errors.scores" class="form-error" role="alert">{{ errors.scores.message }} <span class="fix">{{ errors.scores.fix }}</span></p>
          <p class="saved" role="status" aria-live="polite">{{ result.scores }}</p>
          <div class="form-actions"><GwButton variant="outline" type="submit" :busy="busy === 'scores'">{{ t('Save scores') }}</GwButton></div>
        </form>
        <p v-else class="num">{{ t('Quality {quality}, speed {speed}.', { quality: model.quality, speed: model.speed }) }}</p>
      </section>

      <section class="block" aria-labelledby="m-price">
        <h3 id="m-price">{{ t('Price') }}</h3>
        <p class="muted">{{ t('{source}. US dollars per million tokens.', { source: priceSourceText(model.priceSource) }) }}</p>
        <form v-if="isAdmin" class="panel-form" novalidate @submit.prevent="onSavePrice">
          <div class="field-pair">
            <GwField v-slot="{ id, describedBy }" :label="t('Input')" :error="priceErrors.input">
              <input :id="id" v-model="input" class="input num-input" inputmode="decimal" autocomplete="off" :aria-describedby="describedBy">
            </GwField>
            <GwField v-slot="{ id, describedBy }" :label="t('Output')" :error="priceErrors.output">
              <input :id="id" v-model="output" class="input num-input" inputmode="decimal" autocomplete="off" :aria-describedby="describedBy">
            </GwField>
          </div>
          <GwField v-slot="{ id, describedBy }" :label="t('Cached input')" :hint="t('Optional. Empty means the model has no cached price.')" :error="priceErrors.cached">
            <input :id="id" v-model="cached" class="input num-input" inputmode="decimal" autocomplete="off" :aria-describedby="describedBy">
          </GwField>
          <p v-if="priceWarning" class="notice" role="status">{{ t(priceWarning) }}</p>
          <p v-if="errors.price" class="form-error" role="alert">{{ errors.price.message }} <span class="fix">{{ errors.price.fix }}</span></p>
          <p class="saved" role="status" aria-live="polite">{{ result.price }}</p>
          <div class="form-actions"><GwButton variant="outline" type="submit" :busy="busy === 'price'">{{ t('Save price') }}</GwButton></div>
        </form>
        <p v-else class="num">{{ t('{input} in, {output} out, cached {cached}.', { input: perMillion(model.inputPrice), output: perMillion(model.outputPrice), cached: model.cachedInputPrice === null ? DASH : perMillion(model.cachedInputPrice) }) }}</p>
        <p v-if="model.isFree && !priceWarning" class="muted">{{ t('This model is free: both prices are 0, and its calls are not charged.') }}</p>
      </section>
    </template>
  </GwPanel>
</template>
