<script setup lang="ts">
import { t } from '../../i18n'
import { ref, watch } from 'vue'
import { api, ApiError, type ProviderKey } from '../../api'
import GwButton from '../../components/GwButton.vue'
import GwField from '../../components/GwField.vue'
import GwPanel from '../../components/GwPanel.vue'
import { plural, shortTime } from '../../format'
import { providerName } from '../../setup-state'

// One provider key and the three things an admin does to it, in the order a key leaves service:
// stop it later (it keeps working for a number of hours while callers move over), stop it now (it
// stops at once), and delete it (only once it has stopped). Each action says what it will do first.
// rejected: the provider refused this key in the last model list update (worked out by the list).
const props = defineProps<{ providerKey: ProviderKey | null; rejected?: boolean }>()
const emit = defineEmits<{ close: []; changed: [] }>()

const hours = ref('24')
const hoursError = ref<string | undefined>()
const confirm = ref<'retire' | 'delete' | null>(null)
const busy = ref<'drain' | 'retire' | 'delete' | null>(null)
const error = ref<ApiError | null>(null)
const done = ref('')

watch(() => props.providerKey?.id, () => { hours.value = '24'; hoursError.value = undefined; confirm.value = null; error.value = null; done.value = '' })

async function run(kind: 'drain' | 'retire' | 'delete', job: () => Promise<string>, close = false) {
  busy.value = kind
  error.value = null
  done.value = ''
  try {
    done.value = await job()
    confirm.value = null
    emit('changed')
    if (close) emit('close')
  } catch (e) {
    if (e instanceof ApiError) error.value = e
    else throw e
  } finally {
    busy.value = null
  }
}

function onDrain() {
  const n = Number(hours.value)
  if (!/^\d+$/.test(hours.value.trim()) || n < 1 || n > 720) { hoursError.value = t('Use a whole number of hours from 1 to 720.'); return }
  hoursError.value = undefined
  return run('drain', async () => {
    await api(`/keys/${encodeURIComponent(props.providerKey!.id)}/drain`, { body: { hours: n } })
    return t('Set to stop in {hours}. Calls use a newer key first until then.', { hours: plural(n, 'hour') })
  })
}
function onRetire() {
  return run('retire', async () => {
    await api(`/keys/${encodeURIComponent(props.providerKey!.id)}/retire`, { body: {} })
    return t('Stopped. Calls no longer use this key.')
  })
}
function onDelete() {
  return run('delete', async () => {
    await api(`/keys/${encodeURIComponent(props.providerKey!.id)}`, { method: 'DELETE' })
    return t('Deleted.')
  }, true)
}
function onAskRetire() { confirm.value = 'retire' }
function onAskDelete() { confirm.value = 'delete' }
function onCancel() { confirm.value = null }
function onClose() { emit('close') }
</script>

<template>
  <GwPanel
    :open="providerKey !== null" :title="providerKey ? providerKey.label : ''"
    :description="providerKey ? (providerKey.last4 ? t('{provider} key, ending in {last4}', { provider: providerName(providerKey.provider), last4: providerKey.last4 }) : t('{provider} key', { provider: providerName(providerKey.provider) })) : ''" @close="onClose"
  >
    <template v-if="providerKey">
      <dl class="facts">
        <div><dt>{{ t('State') }}</dt><dd>{{ rejected ? t('Key rejected') : providerKey.status === 'draining' ? (providerKey.drain_until ? t('Stops at {time}', { time: shortTime(providerKey.drain_until) }) : t('Draining')) : providerKey.status === 'retired' ? t('Stopped') : t('Active') }}</dd></div>
        <div><dt>{{ t('Added') }}</dt><dd class="num">{{ shortTime(providerKey.created_at) }}</dd></div>
      </dl>
      <p v-if="rejected" class="callout key-rejected">{{ t('{provider} refused this key in the last model list update. Add a new key from {provider}, then stop this one.', { provider: providerName(providerKey.provider) }) }}</p>

      <section v-if="providerKey.status !== 'retired'" class="block" aria-labelledby="k-drain">
        <h3 id="k-drain">{{ t('Stop later') }}</h3>
        <p class="muted">{{ t('The key keeps working for the hours you set. Calls use a newer key first.') }}</p>
        <form class="panel-form" novalidate @submit.prevent="onDrain">
          <GwField v-slot="{ id, describedBy }" :label="t('Hours')" :hint="t('From 1 to 720.')" :error="hoursError">
            <input :id="id" v-model="hours" class="input num-input" inputmode="numeric" autocomplete="off" :aria-describedby="describedBy">
          </GwField>
          <div class="form-actions"><GwButton variant="outline" type="submit" :busy="busy === 'drain'">{{ t('Stop after these hours') }}</GwButton></div>
        </form>
      </section>

      <section v-if="providerKey.status !== 'retired'" class="block danger-block" aria-labelledby="k-retire">
        <h3 id="k-retire">{{ t('Stop now') }}</h3>
        <p>{{ t('Calls stop using this key at once. If it is the only key for its provider, calls to that provider fail until you add another.') }}</p>
        <div v-if="confirm !== 'retire'" class="form-actions"><GwButton variant="danger" @click="onAskRetire">{{ t('Stop using this key now') }}</GwButton></div>
        <div v-else class="form-actions">
          <GwButton variant="danger" :busy="busy === 'retire'" @click="onRetire">{{ t('Yes, stop "{label}" now', { label: providerKey.label }) }}</GwButton>
          <GwButton variant="ghost" :disabled="busy !== null" @click="onCancel">{{ t('Keep it') }}</GwButton>
        </div>
      </section>

      <section class="block danger-block" aria-labelledby="k-delete">
        <h3 id="k-delete">{{ t('Delete') }}</h3>
        <p v-if="providerKey.status !== 'retired'">{{ t('Only a stopped key can be deleted. Stop it first.') }}</p>
        <template v-else>
          <p>{{ t('Deleting removes the stored, encrypted key for good. The log keeps the label of the calls it made.') }}</p>
          <div v-if="confirm !== 'delete'" class="form-actions"><GwButton variant="danger" @click="onAskDelete">{{ t('Delete this key') }}</GwButton></div>
          <div v-else class="form-actions">
            <GwButton variant="danger" :busy="busy === 'delete'" @click="onDelete">{{ t('Yes, delete "{label}"', { label: providerKey.label }) }}</GwButton>
            <GwButton variant="ghost" :disabled="busy !== null" @click="onCancel">{{ t('Keep it') }}</GwButton>
          </div>
        </template>
      </section>

      <p v-if="error" class="form-error" role="alert">{{ error.message }} <span class="fix">{{ error.fix }}</span></p>
      <p class="saved" role="status" aria-live="polite">{{ done }}</p>
    </template>
  </GwPanel>
</template>
