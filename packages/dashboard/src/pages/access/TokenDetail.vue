<script setup lang="ts">
import { t } from '../../i18n'
import { computed, ref, watch } from 'vue'
import { api, ApiError, type GatewayToken } from '../../api'
import GwButton from '../../components/GwButton.vue'
import GwPanel from '../../components/GwPanel.vue'
import { shortTime } from '../../format'
import { tierName } from '../../models-logic'
import { namespaceListText } from '../../token-form'

// One access key: what it may do, and the way to revoke it. The key value is not here: the gateway
// shows it once, when it is made, and keeps only a hash.
// capsText comes from the tab's own caps(tok), so this panel never disagrees with the list row for
// the same key (it used to read only daily_cap_usd/monthly_cap_usd and miss any Alerts-page rule).
const props = defineProps<{ token: GatewayToken | null; who: string; capsText: string; noLimit: boolean; canSetLimit: boolean }>()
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
    done.value = t('Revoked "{label}". Calls that use it fail from now on.', { label: props.token.label })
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
const limitLink = computed(() => ({ path: '/alerts', query: { rule: 'new', kind: 'cap', actor: props.token?.actor_id ?? '' } }))
</script>

<template>
  <GwPanel :open="token !== null" :title="token?.label ?? ''" :description="token ? who : ''" @close="onClose">
    <template v-if="token">
      <dl class="facts">
        <div><dt>{{ t('Kind') }}</dt><dd>{{ token.actor_type === 'human' ? t('A person') : t('An app or feature') }}</dd></div>
        <div><dt>{{ t('Apps') }}</dt><dd>{{ namespaceListText(token.allowed_namespaces) }}</dd></div>
        <div><dt>{{ t('Model choices') }}</dt><dd>{{ token.allowed_tiers ? token.allowed_tiers.map(tierName).join(', ') : t('All model choices') }}</dd></div>
        <div><dt>{{ t('Models') }}</dt><dd>{{ token.allowed_models ? token.allowed_models.join(', ') : t('Any the model choices use') }}</dd></div>
        <div>
          <dt>{{ t('Spending limit') }}</dt>
          <dd class="num">
            {{ capsText }}
            <span class="muted block-text">
              <RouterLink v-if="noLimit && canSetLimit" class="card-link" :to="limitLink">{{ t('Set a spending limit for this key') }}</RouterLink>
              <RouterLink v-else class="card-link" to="/alerts">{{ t('Spending limits by caller, app or owner also live on the Alerts and limits page.') }}</RouterLink>
            </span>
          </dd>
        </div>
        <div><dt>{{ t('Made') }}</dt><dd class="num">{{ shortTime(token.created_at) }}</dd></div>
        <div><dt>{{ t('Expires') }}</dt><dd class="num">{{ token.expires_at === null ? t('Never') : shortTime(token.expires_at) }}</dd></div>
        <div v-if="token.revoked_at !== null"><dt>{{ t('Revoked') }}</dt><dd class="num">{{ shortTime(token.revoked_at) }}</dd></div>
      </dl>

      <section v-if="token.revoked_at === null" class="danger-block" aria-labelledby="revoke-h">
        <h3 id="revoke-h" class="block-title">{{ t('Revoke') }}</h3>
        <p>{{ t('Revoking stops every call that uses this access key. It cannot be undone. Make a new access key to restore access.') }}</p>
        <div v-if="!confirming" class="form-actions"><GwButton variant="danger" @click="onAsk">{{ t('Revoke this access key') }}</GwButton></div>
        <div v-else class="form-actions">
          <GwButton variant="danger" :busy="busy" @click="onRevoke">{{ t('Yes, revoke "{label}"', { label: token.label }) }}</GwButton>
          <GwButton variant="ghost" :disabled="busy" @click="onCancel">{{ t('Keep it') }}</GwButton>
        </div>
        <p v-if="error" class="form-error" role="alert">{{ error.message }} <span class="fix">{{ error.fix }}</span></p>
      </section>
      <p class="saved" role="status" aria-live="polite">{{ done }}</p>
    </template>
  </GwPanel>
</template>
