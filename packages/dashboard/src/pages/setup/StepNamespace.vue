<script setup lang="ts">
import { t } from '../../i18n'
import { ref } from 'vue'
import { api, ApiError, type Namespace } from '../../api'
import GwButton from '../../components/GwButton.vue'
import GwField from '../../components/GwField.vue'

// Step 4: the first namespace. Every call names its namespace, so spend and logs can be split by
// the part of your product that made the call.
const emit = defineEmits<{ done: [] }>()

const name = ref('')
const busy = ref(false)
const error = ref<ApiError | null>(null)
const created = ref<Namespace | null>(null)

async function onCreate() {
  error.value = null
  if (!name.value.trim()) {
    error.value = new ApiError(0, 'missing', t('Enter a name for the namespace.'), '')
    return
  }
  busy.value = true
  try {
    created.value = await api<Namespace>('/namespaces', { body: { name: name.value.trim() } })
    emit('done')
  } catch (e) {
    if (e instanceof ApiError) error.value = e
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div v-if="created" class="result" role="status">
    <span class="dot ok" aria-hidden="true" />
    <p>{{ t('Created the namespace {name}.', { name: created.name }) }} {{ t('Calls that name it are counted under it.') }}</p>
  </div>
  <form v-else class="step-form" novalidate @submit.prevent="onCreate">
    <GwField
      v-slot="{ id, describedBy, invalid }" :label="t('Namespace')"
      :hint="t('Lowercase letters, digits and dashes, in up to 5 parts joined by dots, such as support.chat.')"
      :error="error"
    >
      <input
        :id="id" v-model="name" class="input code" type="text" autocomplete="off" spellcheck="false" autocapitalize="off" maxlength="200"
        required :aria-describedby="describedBy" :aria-invalid="invalid"
      >
    </GwField>
    <div class="actions">
      <GwButton variant="primary" type="submit" :busy="busy">{{ t('Create namespace') }}</GwButton>
    </div>
  </form>
</template>
