<script setup lang="ts">
import { t } from '../../i18n'
import { ref } from 'vue'
import { api, ApiError } from '../../api'
import GwButton from '../../components/GwButton.vue'
import GwField from '../../components/GwField.vue'
import { refreshState } from '../../session'

// Step 1: the setup code from the server log, and the first admin's email and name.
// The code is kept in this component only and cleared once it is used.
const emit = defineEmits<{ done: [] }>()

const code = ref('')
const email = ref('')
const name = ref('')
const busy = ref(false)
const error = ref<ApiError | null>(null)
// Empty fields are named when the person presses the button, so the button never sits greyed out.
const missing = ref<Record<'code' | 'name' | 'email', string | null>>({ code: null, name: null, email: null })

function checkFilled(): boolean {
  missing.value = {
    code: code.value.trim() ? null : t('Enter the setup code from the server log.'),
    name: name.value.trim() ? null : t('Enter your name.'),
    email: email.value.trim() ? null : t('Enter your email address.'),
  }
  return !missing.value.code && !missing.value.name && !missing.value.email
}

async function onClaim() {
  if (!checkFilled()) return
  busy.value = true
  error.value = null
  try {
    await api('/setup', { body: { code: code.value.trim(), email: email.value.trim(), name: name.value.trim() }, handle401: true })
    code.value = ''
    await refreshState()
    emit('done')
  } catch (e) {
    if (e instanceof ApiError) error.value = e
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <form class="step-form" novalidate @submit.prevent="onClaim">
    <GwField
      v-slot="{ id, describedBy, invalid }" :label="t('Setup code')"
      :hint="t('Printed in the server log when the gateway starts. It works for 24 hours.')"
      :error="missing.code ?? (error?.code === 'forbidden' || error?.code === 'setup_done' ? error : null)"
    >
      <input
        :id="id" v-model="code" class="input code" type="text" autocomplete="off" spellcheck="false" autocapitalize="characters"
        required :aria-describedby="describedBy" :aria-invalid="invalid"
      >
    </GwField>
    <div class="pair">
      <GwField v-slot="{ id, describedBy, invalid }" :label="t('Your name')" :error="missing.name">
        <input :id="id" v-model="name" class="input" type="text" autocomplete="name" required :aria-describedby="describedBy" :aria-invalid="invalid">
      </GwField>
      <GwField v-slot="{ id, describedBy, invalid }" :label="t('Your email')" :error="missing.email">
        <input :id="id" v-model="email" class="input" type="email" autocomplete="email" inputmode="email" required :aria-describedby="describedBy" :aria-invalid="invalid">
      </GwField>
    </div>
    <p v-if="error && error.code !== 'forbidden' && error.code !== 'setup_done'" class="form-error" role="alert">
      {{ error.message }} <span>{{ error.fix }}</span>
    </p>
    <div class="actions">
      <GwButton variant="primary" type="submit" :busy="busy">{{ t('Claim and sign in') }}</GwButton>
      <span class="muted">{{ t('You become the first admin.') }}</span>
    </div>
  </form>
</template>
