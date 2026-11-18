<script setup lang="ts">
import { ref, watch } from 'vue'
import { api, ApiError, type ProviderKey } from '../../api'
import GwButton from '../../components/GwButton.vue'
import GwField from '../../components/GwField.vue'
import GwPanel from '../../components/GwPanel.vue'
import { shortTime } from '../../format'
import { providerName } from '../../setup-state'

// One provider key and the three things an admin does to it, in the order a key leaves service:
// drain it (it keeps working for a number of hours while callers move over), retire it (it stops
// at once), and delete it (only once it is retired). Each action says what it will do first.
const props = defineProps<{ providerKey: ProviderKey | null }>()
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
  if (!/^\d+$/.test(hours.value.trim()) || n < 1 || n > 720) { hoursError.value = 'Use a whole number of hours from 1 to 720.'; return }
  hoursError.value = undefined
  return run('drain', async () => {
    await api(`/keys/${encodeURIComponent(props.providerKey!.id)}/drain`, { body: { hours: n } })
    return `Draining. The key keeps working for ${n} ${n === 1 ? 'hour' : 'hours'}, then calls stop using it. A newer active key is preferred meanwhile.`
  })
}
function onRetire() {
  return run('retire', async () => {
    await api(`/keys/${encodeURIComponent(props.providerKey!.id)}/retire`, { body: {} })
    return 'Retired. Calls no longer use this key.'
  })
}
function onDelete() {
  return run('delete', async () => {
    await api(`/keys/${encodeURIComponent(props.providerKey!.id)}`, { method: 'DELETE' })
    return 'Deleted.'
  }, true)
}
function onAskRetire() { confirm.value = 'retire' }
function onAskDelete() { confirm.value = 'delete' }
function onCancel() { confirm.value = null }
function onClose() { emit('close') }
</script>

<template>
  <GwPanel
    :open="providerKey !== null" :title="providerKey ? `${providerKey.label}` : ''"
    :description="providerKey ? `${providerName(providerKey.provider)} key${providerKey.last4 ? ', ending in ' + providerKey.last4 : ''}` : ''" @close="onClose"
  >
    <template v-if="providerKey">
      <dl class="facts">
        <div><dt>State</dt><dd>{{ providerKey.status === 'draining' && providerKey.drain_until ? `Draining until ${shortTime(providerKey.drain_until)}` : providerKey.status }}</dd></div>
        <div><dt>Added</dt><dd class="num">{{ shortTime(providerKey.created_at) }}</dd></div>
      </dl>

      <section v-if="providerKey.status !== 'retired'" class="block" aria-labelledby="k-drain">
        <h3 id="k-drain">Drain</h3>
        <p class="muted">Use this to change keys without a gap. The key keeps working for the hours you set, and a newer active key is preferred meanwhile.</p>
        <form class="panel-form" novalidate @submit.prevent="onDrain">
          <GwField v-slot="{ id, describedBy }" label="Hours" hint="From 1 to 720." :error="hoursError">
            <input :id="id" v-model="hours" class="input num-input" inputmode="numeric" autocomplete="off" :aria-describedby="describedBy">
          </GwField>
          <div class="form-actions"><GwButton variant="outline" type="submit" :busy="busy === 'drain'">Start draining</GwButton></div>
        </form>
      </section>

      <section v-if="providerKey.status !== 'retired'" class="block danger-block" aria-labelledby="k-retire">
        <h3 id="k-retire">Retire</h3>
        <p>Calls stop using this key at once. If it is the only key for its provider, calls to that provider fail until you add another.</p>
        <div v-if="confirm !== 'retire'" class="form-actions"><GwButton variant="danger" @click="onAskRetire">Retire this key</GwButton></div>
        <div v-else class="form-actions">
          <GwButton variant="danger" :busy="busy === 'retire'" @click="onRetire">Yes, retire "{{ providerKey.label }}"</GwButton>
          <GwButton variant="ghost" :disabled="busy !== null" @click="onCancel">Keep it</GwButton>
        </div>
      </section>

      <section class="block danger-block" aria-labelledby="k-delete">
        <h3 id="k-delete">Delete</h3>
        <p v-if="providerKey.status !== 'retired'">Only a retired key can be deleted. Retire this one first.</p>
        <template v-else>
          <p>Deleting removes the stored, encrypted key for good. The log keeps the label of the calls it made.</p>
          <div v-if="confirm !== 'delete'" class="form-actions"><GwButton variant="danger" @click="onAskDelete">Delete this key</GwButton></div>
          <div v-else class="form-actions">
            <GwButton variant="danger" :busy="busy === 'delete'" @click="onDelete">Yes, delete "{{ providerKey.label }}"</GwButton>
            <GwButton variant="ghost" :disabled="busy !== null" @click="onCancel">Keep it</GwButton>
          </div>
        </template>
      </section>

      <p v-if="error" class="form-error" role="alert">{{ error.message }} <span class="fix">{{ error.fix }}</span></p>
      <p class="saved" role="status" aria-live="polite">{{ done }}</p>
    </template>
  </GwPanel>
</template>
