<script setup lang="ts">
import { t } from '../../i18n'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { api, ApiError, type ProviderKey } from '../../api'
import GwButton from '../../components/GwButton.vue'
import GwField from '../../components/GwField.vue'
import GwSelect, { type GwOption } from '../../components/GwSelect.vue'
import { defaultKeyLabel, KEY_PAGES, providerFromKey, providerName } from '../../setup-state'

// The form that adds a provider key, shown in a side panel.
// The key is sent once and stored encrypted by the gateway. This component keeps it in its own state
// only: the field is a password field, it is emptied as soon as the gateway has saved it, and again
// when the panel closes (the parent calls reset) or this component goes away.
// keys: the saved keys, so an empty Label gets the next free name, as setup does ("Anthropic key 2").
const props = withDefaults(defineProps<{ providers: string[]; keys?: Pick<ProviderKey, 'provider' | 'label'>[] }>(), { keys: () => [] })
const emit = defineEmits<{ saved: [key: ProviderKey] }>()

// No default, except a pasted key whose start names one provider (sk-or-, sk-ant-). The select stays
// editable, and a guess replaces the choice only when the guess itself changes.
const provider = ref<string | null>(null)
const label = ref('')
const secret = ref('')
const busy = ref(false)
const error = ref<ApiError | null>(null)
const missing = ref<Record<'provider' | 'secret', string | null>>({ provider: null, secret: null })

const options = computed<GwOption[]>(() => props.providers.map((p) => ({ value: p, label: providerName(p) })))
const autoLabel = computed(() => (provider.value ? defaultKeyLabel(provider.value, props.keys) : ''))
/** The field is named after the chosen provider ("OpenRouter key"), so it matches the heading. */
const keyLabel = computed(() => (provider.value ? t('{provider} key', { provider: providerName(provider.value) }) : t('Provider key')))
const keyPage = computed(() => (provider.value ? KEY_PAGES[provider.value] ?? null : null))

let lastGuess: string | null = null
watch(secret, (v) => {
  const guess = providerFromKey(v)
  if (guess && guess !== lastGuess && props.providers.includes(guess)) provider.value = guess
  lastGuess = guess
})

function checkFilled(): boolean {
  missing.value = {
    provider: provider.value ? null : t('Choose the provider this key is for.'),
    secret: secret.value.trim() ? null : t('Paste the API key from the provider.'),
  }
  return !missing.value.provider && !missing.value.secret
}

async function onSubmit() {
  if (!checkFilled()) return
  busy.value = true
  error.value = null
  try {
    const key = await api<ProviderKey>('/keys', { body: { provider: provider.value, label: label.value.trim() || autoLabel.value, secret: secret.value } })
    // Gone from the page the moment it is saved.
    secret.value = ''
    label.value = ''
    emit('saved', key)
  } catch (e) {
    if (e instanceof ApiError) error.value = e
    else throw e
  } finally {
    busy.value = false
  }
}

/** Empties every field. The parent calls this when the panel closes. */
function reset() {
  secret.value = ''
  label.value = ''
  error.value = null
  missing.value = { provider: null, secret: null }
  provider.value = null
  lastGuess = null
}

defineExpose({ reset })
onBeforeUnmount(() => { secret.value = '' })
</script>

<template>
  <form class="panel-form" novalidate @submit.prevent="onSubmit">
    <GwField v-slot="{ id, describedBy }" :label="t('Provider')" :hint="t('The service that bills you for the calls.')" :error="missing.provider">
      <GwSelect :id="id" v-model="provider" :options="options" :placeholder="t('Choose a provider')" :aria-describedby="describedBy" />
    </GwField>
    <GwField v-slot="{ id, describedBy }" :label="t('Label (optional)')" :hint="autoLabel ? t('Leave it empty to name it {label}.', { label: autoLabel }) : t('A name to tell your keys apart.')">
      <input :id="id" v-model="label" name="label" class="input" type="text" autocomplete="off" maxlength="100" :placeholder="autoLabel" :aria-describedby="describedBy">
    </GwField>
    <GwField v-slot="{ id, describedBy, invalid }" :label="keyLabel" :hint="t('Sent once, then stored encrypted. It is never shown again.')" :error="missing.secret ?? error">
      <input
        :id="id" v-model="secret" name="secret" class="input mono-input" type="password" autocomplete="off" spellcheck="false"
        :aria-describedby="describedBy" :aria-invalid="invalid"
      >
    </GwField>
    <p v-if="keyPage" class="hint-line key-page">
      <a :href="keyPage" target="_blank" rel="noopener noreferrer">{{ t('Get a key from {provider}', { provider: providerName(provider ?? '') }) }}</a>
      <span class="muted">{{ t('Opens in a new tab. Create a key there, copy it, and paste it above.') }}</span>
    </p>
    <div class="form-actions">
      <GwButton variant="primary" type="submit" :busy="busy">{{ t('Save key') }}</GwButton>
    </div>
  </form>
</template>

<style scoped>
.key-page { display: grid; gap: 2px; margin-top: -8px; }
.key-page a { color: var(--text); text-decoration: underline; text-underline-offset: 2px; width: fit-content; }
</style>
