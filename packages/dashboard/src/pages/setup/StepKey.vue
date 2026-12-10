<script setup lang="ts">
import { t } from '../../i18n'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { api, ApiError, type ProviderKey } from '../../api'
import GwButton from '../../components/GwButton.vue'
import GwField from '../../components/GwField.vue'
import GwSelect, { type GwOption } from '../../components/GwSelect.vue'
import { keySummary, providerName } from '../../setup-state'

// Step 2: the first provider key. The key is sent once, encrypted by the gateway, and never shown
// again: after saving, only the label and the last 4 characters show. The secret lives in this
// component's state only and is cleared after saving and when the step closes.
const emit = defineEmits<{ done: [] }>()

const providers = ref<string[]>([])
const provider = ref<string | null>(null)
const label = ref('')
const secret = ref('')
const busy = ref(false)
const error = ref<ApiError | null>(null)
const saved = ref<ProviderKey | null>(null)

// Where each provider hands out API keys. A provider with no page here shows no link.
const KEY_PAGES: Record<string, string> = {
  openrouter: 'https://openrouter.ai/settings/keys',
  openai: 'https://platform.openai.com/api-keys',
  anthropic: 'https://console.anthropic.com/settings/keys',
  google: 'https://aistudio.google.com/apikey',
  zenmux: 'https://zenmux.ai/platform/pay-as-you-go',
}
// OpenRouter reaches models from every big provider with one key, so it is the simplest start.
const SUGGESTED = 'openrouter'

const options = computed<GwOption[]>(() => providers.value.map((p) => ({ value: p, label: p === SUGGESTED ? t('{provider} (one key for most AI models)', { provider: providerName(p) }) : providerName(p) })))
const keyPage = computed(() => (provider.value ? KEY_PAGES[provider.value] ?? null : null))
// The label follows the provider until the person types their own.
let labelTouched = false
watch(provider, (p) => { if (p && !labelTouched) label.value = t('{provider} key', { provider: providerName(p) }) })
function onLabelInput() { labelTouched = true }

async function loadProviders() {
  try {
    providers.value = (await api<{ providers: string[] }>('/providers')).providers
    if (!provider.value && providers.value.includes(SUGGESTED)) provider.value = SUGGESTED
  } catch (e) {
    if (e instanceof ApiError) error.value = e
  }
}

const missing = ref<Record<'provider' | 'label' | 'secret', string | null>>({ provider: null, label: null, secret: null })

function checkFilled(): boolean {
  missing.value = {
    provider: provider.value ? null : t('Choose the provider this key is for.'),
    label: label.value.trim() ? null : t('Give the key a name.'),
    secret: secret.value.trim() ? null : t('Paste the API key from the provider.'),
  }
  return !missing.value.provider && !missing.value.label && !missing.value.secret
}

async function onSave() {
  if (!checkFilled()) return
  busy.value = true
  error.value = null
  try {
    saved.value = await api<ProviderKey>('/keys', { body: { provider: provider.value, label: label.value.trim(), secret: secret.value } })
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
    <GwField v-slot="{ id, describedBy, invalid }" :label="t('API key')" :error="missing.secret ?? error">
      <input
        :id="id" v-model="secret" class="input code" type="password" autocomplete="off" spellcheck="false" required
        :aria-describedby="describedBy" :aria-invalid="invalid"
      >
    </GwField>
    <p v-if="keyPage" class="hint-line">
      <a :href="keyPage" target="_blank" rel="noopener noreferrer">{{ t('Get a key from {provider}', { provider: providerName(provider ?? '') }) }}</a>
      <span class="muted">{{ t('Opens in a new tab. Create a key there, copy it, and paste it above.') }}</span>
    </p>
    <GwField v-slot="{ id, describedBy }" :label="t('Name for this key')" :hint="t('Only you see this name. It helps if you add more keys later.')" :error="missing.label">
      <input :id="id" v-model="label" class="input" type="text" autocomplete="off" maxlength="100" required :aria-describedby="describedBy" @input="onLabelInput">
    </GwField>
    <div class="actions">
      <GwButton variant="primary" type="submit" :busy="busy">{{ t('Save key') }}</GwButton>
    </div>
  </form>
</template>

<style scoped>
.hint-line { display: grid; gap: 2px; margin-top: -8px; font-size: var(--fs-small); }
.hint-line a { color: var(--text); text-decoration: underline; text-underline-offset: 2px; width: fit-content; }
</style>
