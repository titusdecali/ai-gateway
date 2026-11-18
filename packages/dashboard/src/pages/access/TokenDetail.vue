<script setup lang="ts">
import { ref, watch } from 'vue'
import { api, ApiError, type GatewayToken } from '../../api'
import GwButton from '../../components/GwButton.vue'
import GwPanel from '../../components/GwPanel.vue'
import { money, shortTime } from '../../format'

// One token: what it may do, and the way to revoke it. The token value is not here: the gateway
// shows it once, when it is made, and keeps only a hash.
const props = defineProps<{ token: GatewayToken | null; who: string }>()
const emit = defineEmits<{ close: []; revoked: [] }>()

const confirming = ref(false)
const busy = ref(false)
const error = ref<ApiError | null>(null)
const done = ref('')

watch(() => props.token?.id, () => { confirming.value = false; error.value = null; done.value = '' })

function onAsk() { confirming.value = true }
function onCancel() { confirming.value = false }

async function onRevoke() {
  if (!props.token) return
  busy.value = true
  error.value = null
  try {
    await api(`/tokens/${encodeURIComponent(props.token.id)}/revoke`, { body: {} })
    done.value = `Revoked "${props.token.label}". Calls that use it fail from now on.`
    confirming.value = false
    emit('revoked')
  } catch (e) {
    if (e instanceof ApiError) error.value = e
    else throw e
  } finally {
    busy.value = false
  }
}

function onClose() { emit('close') }
</script>

<template>
  <GwPanel :open="token !== null" :title="token?.label ?? ''" :description="token ? who : ''" @close="onClose">
    <template v-if="token">
      <dl class="facts">
        <div><dt>Kind</dt><dd>{{ token.actor_type === 'human' ? 'A person' : 'An agent' }}</dd></div>
        <div><dt>Namespaces</dt><dd>{{ token.allowed_namespaces.join(', ') }}</dd></div>
        <div><dt>Tiers</dt><dd>{{ token.allowed_tiers ? token.allowed_tiers.join(', ') : 'All tiers' }}</dd></div>
        <div><dt>Models</dt><dd>{{ token.allowed_models ? token.allowed_models.join(', ') : 'Any the tiers use' }}</dd></div>
        <div><dt>Daily cap</dt><dd class="num">{{ token.daily_cap_usd === null ? 'None' : money(token.daily_cap_usd) }}</dd></div>
        <div><dt>Monthly cap</dt><dd class="num">{{ token.monthly_cap_usd === null ? 'None' : money(token.monthly_cap_usd) }}</dd></div>
        <div><dt>Made</dt><dd class="num">{{ shortTime(token.created_at) }}</dd></div>
        <div><dt>Expires</dt><dd class="num">{{ token.expires_at === null ? 'Never' : shortTime(token.expires_at) }}</dd></div>
        <div v-if="token.revoked_at !== null"><dt>Revoked</dt><dd class="num">{{ shortTime(token.revoked_at) }}</dd></div>
      </dl>

      <section v-if="token.revoked_at === null" class="danger-block" aria-labelledby="revoke-h">
        <h3 id="revoke-h" class="block-title">Revoke</h3>
        <p>Revoking stops every call that uses this token. It cannot be undone. Make a new token to restore access.</p>
        <div v-if="!confirming" class="form-actions"><GwButton variant="danger" @click="onAsk">Revoke this token</GwButton></div>
        <div v-else class="form-actions">
          <GwButton variant="danger" :busy="busy" @click="onRevoke">Yes, revoke "{{ token.label }}"</GwButton>
          <GwButton variant="ghost" :disabled="busy" @click="onCancel">Keep it</GwButton>
        </div>
        <p v-if="error" class="form-error" role="alert">{{ error.message }} <span class="fix">{{ error.fix }}</span></p>
      </section>
      <p class="saved" role="status" aria-live="polite">{{ done }}</p>
    </template>
  </GwPanel>
</template>
