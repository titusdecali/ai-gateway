<script setup lang="ts">
import { t } from '../../i18n'
import { computed, onBeforeUnmount, ref } from 'vue'
import { api, ApiError, type ProviderKey } from '../../api'
import GwButton from '../../components/GwButton.vue'
import GwField from '../../components/GwField.vue'
import GwSelect, { type GwOption } from '../../components/GwSelect.vue'
import { providerName } from '../../setup-state'

// The form that adds a provider key, shown in a side panel.
// The key is sent once and stored encrypted by the gateway. This component keeps it in its own state
// only: the field is a password field, it is emptied as soon as the gateway has saved it, and again
// when the panel closes (the parent calls reset) or this component goes away.
const props = defineProps<{ providers: string[] }>()
const emit = defineEmits<{ saved: [key: ProviderKey] }>()

// No default: which provider a key belongs to is a choice to make on purpose.
const provider = ref<string | null>(null)
const label = ref('')
const secret = ref('')
const busy = ref(false)
const error = ref<ApiError | null>(null)
const missing = ref<Record<'provider' | 'label' | 'secret', string | null>>({ provider: null, label: null, secret: null })

const options = computed<GwOption[]>(() => props.providers.map((p) => ({ value: p, label: providerName(p) })))

function checkFilled(): boolean {
  missing.value = {
    provider: provider.value ? null : t('Choose the provider this key is for.'),
    label: label.value.trim() ? null : t('Give the key a label, such as prod.'),
    secret: secret.value.trim() ? null : t('Paste the API key from the provider.'),
  }
  return !missing.value.provider && !missing.value.label && !missing.value.secret
}

async function onSubmit() {
  if (!checkFilled()) return
  busy.value = true
  error.value = null
  try {
    const key = await api<ProviderKey>('/keys', { body: { provider: provider.value, label: label.value.trim(), secret: secret.value } })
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
  missing.value = { provider: null, label: null, secret: null }
  provider.value = null
}

defineExpose({ reset })
onBeforeUnmount(() => { secret.value = '' })
</script>

<template>
  <form class="panel-form" novalidate @submit.prevent="onSubmit">
    <GwField v-slot="{ id, describedBy }" :label="t('Provider')" :hint="t('The service that bills you for the calls.')" :error="missing.provider">
      <GwSelect :id="id" v-model="provider" :options="options" :placeholder="t('Choose a provider')" :aria-describedby="describedBy" />
    </GwField>
    <GwField v-slot="{ id, describedBy }" :label="t('Label')" :hint="t('A name to tell your keys apart.')" :error="missing.label">
      <input :id="id" v-model="label" name="label" class="input" type="text" autocomplete="off" maxlength="100" :aria-describedby="describedBy">
    </GwField>
    <GwField v-slot="{ id, describedBy, invalid }" :label="t('API key')" :hint="t('Sent once, then stored encrypted. It is never shown again.')" :error="missing.secret ?? error">
      <input
        :id="id" v-model="secret" name="secret" class="input mono-input" type="password" autocomplete="off" spellcheck="false"
        :aria-describedby="describedBy" :aria-invalid="invalid"
      >
    </GwField>
    <div class="form-actions">
      <GwButton variant="primary" type="submit" :busy="busy">{{ t('Save key') }}</GwButton>
    </div>
  </form>
</template>
