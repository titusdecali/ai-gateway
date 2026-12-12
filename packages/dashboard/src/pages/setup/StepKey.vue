<script setup lang="ts">
import { t } from '../../i18n'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { api, ApiError, type ProviderKey } from '../../api'
import GwButton from '../../components/GwButton.vue'
import GwField from '../../components/GwField.vue'
import GwSelect, { type GwOption } from '../../components/GwSelect.vue'
import { KEY_PAGES, keySummary, providerFromKey, providerName } from '../../setup-state'

// Step 2: the first provider key, named after its provider (renaming is on Models, Provider keys). The key is sent once, encrypted by the gateway, and never shown
// again: after saving, only the label and the last 4 characters show. The secret lives in this
// component's state only and is cleared after saving and when the step closes.
const emit = defineEmits<{ done: [] }>()

const providers = ref<string[]>([])
const provider = ref<string | null>(null)
const secret = ref('')
const busy = ref(false)
const error = ref<ApiError | null>(null)
const saved = ref<ProviderKey | null>(null)

// OpenRouter reaches models from every big provider with one key, so it is the simplest start.
const SUGGESTED = 'openrouter'

const options = computed<GwOption[]>(() => providers.value.map((p) => ({ value: p, label: p === SUGGESTED ? t('{provider} (one key for most AI models)', { provider: providerName(p) }) : providerName(p) })))
/** The field is named after the chosen provider ("OpenRouter key"), so it matches the heading. */
const keyLabel = computed(() => (provider.value ? t('{provider} key', { provider: providerName(provider.value) }) : t('Provider key')))
const keyPage = computed(() => (provider.value ? KEY_PAGES[provider.value] ?? null : null))

// A pasted key whose start names one provider (sk-or- OpenRouter, sk-ant- Anthropic) picks it. A plain
// "sk-" picks nothing. The select stays editable: a guess replaces the choice only when the guess changes.
let lastGuess: string | null = null
watch(secret, (v) => {
  const guess = providerFromKey(v)
  if (guess && guess !== lastGuess && providers.value.includes(guess)) provider.value = guess
  lastGuess = guess
})

async function loadProviders() {
  try {
    providers.value = (await api<{ providers: string[] }>('/providers')).providers
    if (!provider.value && providers.value.includes(SUGGESTED)) provider.value = SUGGESTED
  } catch (e) {
    if (e instanceof ApiError) error.value = e
  }
}

const missing = ref<Record<'provider' | 'secret', string | null>>({ provider: null, secret: null })

function checkFilled(): boolean {
  missing.value = {
    provider: provider.value ? null : t('Choose the provider this key is for.'),
    secret: secret.value.trim() ? null : t('Paste the API key from the provider.'),
  }
  return !missing.value.provider && !missing.value.secret
}

async function onSave() {
  if (!checkFilled()) return
  busy.value = true
  error.value = null
  try {
    saved.value = await api<ProviderKey>('/keys', { body: { provider: provider.value, label: t('{provider} key', { provider: providerName(provider.value ?? '') }), secret: secret.value } })
    secret.value = ''
    emit('done')
  } catch (e) {
    if (e instanceof ApiError) error.value = e
  } finally {
    busy.value = false
  }
}

onMounted(loadProviders)
onBeforeUnmount(() => { secret.value = '' })
</script>

<template>
  <div v-if="saved" class="result" role="status">
    <span class="dot ok" aria-hidden="true" />
    <p>{{ t('Saved the {key}. The gateway keeps it encrypted and never shows it again.', { key: keySummary(saved) }) }}</p>
  </div>
  <form v-else class="step-form" novalidate @submit.prevent="onSave">
    <p>{{ t('The gateway uses this key to reach the AI. Your apps never see it.') }}</p>
    <GwField v-slot="{ id, describedBy }" :label="t('AI provider')" :hint="t('The company that runs the AI models and bills you for them.')" :error="missing.provider">
      <GwSelect :id="id" v-model="provider" :options="options" :placeholder="t('Choose a provider')" :aria-describedby="describedBy" />
    </GwField>
    <GwField v-slot="{ id, describedBy, invalid }" :label="keyLabel" :error="missing.secret ?? error">
      <input
        :id="id" v-model="secret" class="input code" type="password" autocomplete="off" spellcheck="false" required
        :aria-describedby="describedBy" :aria-invalid="invalid"
      >
    </GwField>
    <p v-if="keyPage" class="hint-line">
      <a :href="keyPage" target="_blank" rel="noopener noreferrer">{{ t('Get a key from {provider}', { provider: providerName(provider ?? '') }) }}</a>
      <span class="muted">{{ t('Opens in a new tab. Create a key there, copy it, and paste it above.') }}</span>
    </p>
    <div class="actions">
      <GwButton variant="primary" type="submit" :busy="busy">{{ t('Save key') }}</GwButton>
    </div>
  </form>
</template>

<style scoped>
.hint-line { display: grid; gap: 2px; margin-top: -8px; font-size: var(--fs-small); }
.hint-line a { color: var(--text); text-decoration: underline; text-underline-offset: 2px; width: fit-content; }
</style>
