<script setup lang="ts">
import { ref } from 'vue'
import { api, ApiError } from '../../api'
import GwButton from '../../components/GwButton.vue'
import GwField from '../../components/GwField.vue'
import { t } from '../../i18n'
import { toast } from '../../toast'
import type { AddressInfo } from './types'

// The dashboard address. The gateway saves it by itself the first time someone sets up or signs in,
// so most people never touch this. It is editable for a gateway that moved to a new address.
const props = defineProps<{ address: AddressInfo }>()
const emit = defineEmits<{ changed: [] }>()

const editing = ref(false)
const value = ref('')
const busy = ref(false)
const error = ref<ApiError | string | null>(null)

function onEdit() {
  value.value = props.address.value ?? window.location.origin
  error.value = null
  editing.value = true
}

function onUseThisPage() {
  value.value = window.location.origin
}

/** One click when nothing is saved yet: this page's own address is the right one. */
async function onSaveThisPage() {
  value.value = window.location.origin
  await onSave()
}

function onCancel() {
  editing.value = false
}

async function onSave() {
  if (!value.value.trim()) { error.value = t('Enter the address.'); return }
  busy.value = true
  error.value = null
  try {
    await api('/settings/address', { method: 'PUT', body: { address: value.value } })
    editing.value = false
    toast(t('Address saved'))
    emit('changed')
  } catch (e) {
    error.value = e instanceof ApiError ? e : t('The address was not saved.')
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="panel kv">
    <form v-if="editing" class="form" novalidate @submit.prevent="onSave">
      <GwField v-slot="{ id, describedBy, invalid }" :label="t('Dashboard address')" :hint="t('The address in your browser bar when you open this dashboard, without /admin.')" :error="error">
        <input :id="id" v-model="value" class="input" type="url" inputmode="url" autocomplete="off" spellcheck="false" :aria-describedby="describedBy" :aria-invalid="invalid">
      </GwField>
      <div class="actions">
        <GwButton variant="primary" type="submit" :busy="busy">{{ t('Save') }}</GwButton>
        <GwButton variant="ghost" @click="onUseThisPage">{{ t('Use this page\'s address') }}</GwButton>
        <GwButton variant="ghost" @click="onCancel">{{ t('Cancel') }}</GwButton>
      </div>
    </form>
    <template v-else>
      <div class="kv-row">
        <span class="k">{{ t('Address') }}</span>
        <span v-if="address.value" class="v mono">{{ address.value }}</span>
        <span v-else class="v muted">{{ t('Not known yet') }}</span>
      </div>
      <p class="note">
        <template v-if="address.fromServer">{{ t('Set by your hosting. Change it there.') }}</template>
        <template v-else-if="address.value">{{ t('Saved by the gateway when you set it up. Change it only if the dashboard moved to a new address.') }}</template>
        <template v-else>{{ t('Links in alert emails and single sign-on need it.') }}</template>
        <span v-if="error && !editing" class="bad">{{ typeof error === 'string' ? error : error.message }}</span>
        <button v-if="!address.fromServer && address.value" type="button" class="card-link" @click="onEdit">{{ t('Change') }}</button>
        <button v-if="!address.fromServer && !address.value" type="button" class="card-link" :disabled="busy" @click="onSaveThisPage">{{ t('Use this page\'s address') }}</button>
      </p>
    </template>
  </div>
</template>

<style scoped>
.form { display: grid; gap: 16px; }
.actions { display: flex; flex-wrap: wrap; gap: 8px; }
.mono { font-family: var(--font-mono); overflow-wrap: anywhere; }
.note .card-link { margin-left: 8px; }
</style>
