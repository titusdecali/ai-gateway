<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { api, ApiError, TIERS, type NewGatewayToken, type User } from '../../api'
import GwButton from '../../components/GwButton.vue'
import GwCopy from '../../components/GwCopy.vue'
import GwField from '../../components/GwField.vue'
import GwPanel from '../../components/GwPanel.vue'
import GwSelect, { type GwOption } from '../../components/GwSelect.vue'
import { buildTokenRequest, expiryOptions, tokenExample, parseList, type TokenContext, type TokenForm } from '../../token-form'

// The "New token" form, and what follows it.
// 1. The form. An admin picks a person or an agent (with an owner). An engineer makes their own token
//    and sees the limits of their grant.
// 2. The answer. The new token shows once, with a copy button and a curl line that runs as pasted.
//    It lives in this component's state only. Closing the panel erases it: no storage, no URL.
const props = defineProps<{
  open: boolean
  ctx: TokenContext
  users: Array<User & { disabled?: boolean }>
  knownNamespaces: string[]
  grant: { allowedNamespaces: string[]; allowedTiers: string[] | null; maxTtlHours: number } | null
}>()
const emit = defineEmits<{ close: []; created: [] }>()

const isAdmin = computed(() => props.ctx.role === 'admin')

function blank(): TokenForm {
  return {
    actorType: 'human', actorId: props.ctx.userId, ownerId: null, label: '', namespaces: '', tiers: props.ctx.grantTiers ? [...props.ctx.grantTiers] : [],
    models: '', dailyCap: '', monthlyCap: '', expiry: isAdmin.value ? '720' : 'default',
  }
}

const form = ref<TokenForm>(blank())
const errors = ref<Record<string, string | undefined>>({})
const apiError = ref<ApiError | null>(null)
const busy = ref(false)
// The one place the token value lives. Set after the gateway answers, cleared when the panel closes.
const created = ref<{ token: string; example: string } | null>(null)

watch(() => props.open, (open) => { if (open) reset() })

function reset() {
  form.value = blank()
  errors.value = {}
  apiError.value = null
  created.value = null
}

// The gateway's refusal names the thing that is wrong. Show it next to that control when it can be told, else under the button.
const apiField = computed<'namespaces' | 'tiers' | 'expiry' | null>(() => {
  const m = apiError.value?.message ?? ''
  if (/namespace/i.test(m)) return 'namespaces'
  if (/tier/i.test(m)) return 'tiers'
  if (/hours|lifetime/i.test(m)) return 'expiry'
  return null
})

const personOptions = computed<GwOption[]>(() => props.users.filter((u) => !u.disabled).map((u) => ({ value: u.id, label: u.name, hint: u.email })))
const expiry = computed<GwOption[]>(() => expiryOptions(props.ctx.role, props.ctx.grantMaxHours).map((o) => ({ value: o.value, label: o.label })))
const suggestions = computed(() => (isAdmin.value ? props.knownNamespaces : props.grant?.allowedNamespaces ?? []).filter((n) => !parseList(form.value.namespaces).includes(n)))
const tierChoices = computed(() => (props.ctx.grantTiers ?? [...TIERS]))

function onActor(type: 'human' | 'agent') {
  form.value.actorType = type
  form.value.actorId = type === 'human' ? props.ctx.userId : ''
  form.value.ownerId = type === 'agent' ? props.ctx.userId : null
}
function onAddNamespace(name: string) {
  form.value.namespaces = [...parseList(form.value.namespaces), name].join(', ')
}
function onTier(tier: string, e: Event) {
  const on = (e.target as HTMLInputElement).checked
  form.value.tiers = on ? [...form.value.tiers, tier] : form.value.tiers.filter((t) => t !== tier)
}

async function onSubmit() {
  const r = buildTokenRequest(form.value, props.ctx)
  if (!r.ok) { errors.value = r.errors; return }
  errors.value = {}
  busy.value = true
  apiError.value = null
  try {
    const made = await api<NewGatewayToken>(r.path, { body: r.body })
    created.value = {
      token: made.token,
      example: tokenExample({ origin: location.origin, token: made.token, namespaces: made.allowed_namespaces, known: props.knownNamespaces, tiers: made.allowed_tiers }),
    }
    emit('created')
  } catch (e) {
    if (e instanceof ApiError) apiError.value = e
    else throw e
  } finally {
    busy.value = false
  }
}

function onClose() {
  // The token is erased here, before the panel goes.
  created.value = null
  form.value = blank()
  emit('close')
}
</script>

<template>
  <GwPanel
    :open="open" :title="created ? 'Your new token' : 'New token'" :description="created ? '' : isAdmin ? 'A token is what a caller holds to use the gateway.' : 'A token for you, inside your grant.'" @close="onClose"
  >
    <div v-if="created" class="reveal">
      <p class="notice" role="status">Copy it now. The gateway keeps no copy it can show again. When you close this panel, the token is gone from the page.</p>
      <div class="secret-box">
        <span class="muted">Token</span>
        <span class="mono" data-testid="new-token">{{ created.token }}</span>
        <div><GwCopy :text="created.token" label="Copy token" /></div>
      </div>
      <div>
        <p class="muted example-label">Try it. This call runs as pasted.</p>
        <pre class="code-block" tabindex="0" aria-label="A curl call that uses the new token">{{ created.example }}</pre>
        <div class="form-actions"><GwCopy :text="created.example" label="Copy curl" /></div>
      </div>
      <div class="form-actions"><GwButton variant="primary" @click="onClose">Done</GwButton></div>
    </div>

    <form v-else id="token-form" class="panel-form" novalidate @submit.prevent="onSubmit">
      <p v-if="!isAdmin && grant" class="grant-sum">
        Your grant: namespaces {{ grant.allowedNamespaces.join(', ') }}; {{ grant.allowedTiers ? 'tiers ' + grant.allowedTiers.join(', ') : 'all tiers' }}; tokens last up to {{ grant.maxTtlHours }} hours.
      </p>

      <template v-if="isAdmin">
        <div class="segmented" role="group" aria-label="Who the token is for">
          <button type="button" :aria-pressed="form.actorType === 'human'" @click="onActor('human')">A person</button>
          <button type="button" :aria-pressed="form.actorType === 'agent'" @click="onActor('agent')">An agent</button>
        </div>
        <GwField v-if="form.actorType === 'human'" v-slot="{ id }" label="Person" hint="The calls are logged under this person." :error="errors.actorId">
          <GwSelect :id="id" v-model="form.actorId" :options="personOptions" placeholder="Choose a person" />
        </GwField>
        <template v-else>
          <GwField v-slot="{ id, describedBy }" label="Agent name" hint="A short name such as invoice-reader. Calls are logged under it." :error="errors.actorId">
            <input :id="id" v-model="form.actorId" class="input" autocomplete="off" maxlength="200" :aria-describedby="describedBy">
          </GwField>
          <GwField v-slot="{ id }" label="Owner" hint="The person who answers for this agent." :error="errors.ownerId">
            <GwSelect :id="id" :model-value="form.ownerId" :options="personOptions" placeholder="Choose the owner" @update:model-value="(v: string) => (form.ownerId = v)" />
          </GwField>
        </template>
      </template>

      <GwField v-slot="{ id, describedBy }" label="Label" hint="Tells this token from the others, such as laptop or nightly job." :error="errors.label">
        <input :id="id" v-model="form.label" class="input" autocomplete="off" maxlength="200" :aria-describedby="describedBy">
      </GwField>

      <GwField v-slot="{ id, describedBy }" label="Namespaces" hint="Separate with commas. billing.* allows billing and everything under it." :error="errors.namespaces ?? (apiField === 'namespaces' ? apiError : null)">
        <input :id="id" v-model="form.namespaces" class="input" autocomplete="off" spellcheck="false" :aria-describedby="describedBy" placeholder="billing.*, support.chat">
        <div v-if="suggestions.length" class="chips">
          <button v-for="n in suggestions.slice(0, 8)" :key="n" type="button" class="chip" @click="onAddNamespace(n)">{{ n }}</button>
        </div>
      </GwField>

      <fieldset class="fieldset">
        <legend>Tiers</legend>
        <div class="check-grid">
          <label v-for="t in tierChoices" :key="t"><input type="checkbox" :checked="form.tiers.includes(t)" @change="onTier(t, $event)">{{ t }}</label>
        </div>
        <p v-if="errors.tiers" class="form-error" role="alert">{{ errors.tiers }}</p>
        <p v-else-if="apiField === 'tiers' && apiError" class="form-error" role="alert">{{ apiError.message }} <span class="fix">{{ apiError.fix }}</span></p>
        <p v-else class="muted hint-line">{{ ctx.grantTiers ? 'Choose from the tiers your grant allows.' : 'None chosen means every tier.' }}</p>
      </fieldset>

      <GwField v-slot="{ id, describedBy }" label="Models (optional)" hint="Pin the token to named models. Empty means any model the tiers use." >
        <input :id="id" v-model="form.models" class="input" autocomplete="off" spellcheck="false" :aria-describedby="describedBy" placeholder="openai/gpt-4.1-mini">
      </GwField>

      <div class="field-pair">
        <GwField v-slot="{ id, describedBy }" label="Daily cap, US dollars" hint="Empty means no cap." :error="errors.dailyCap">
          <input :id="id" v-model="form.dailyCap" class="input num-input" inputmode="decimal" autocomplete="off" :aria-describedby="describedBy">
        </GwField>
        <GwField v-slot="{ id, describedBy }" label="Monthly cap, US dollars" hint="Empty means no cap." :error="errors.monthlyCap">
          <input :id="id" v-model="form.monthlyCap" class="input num-input" inputmode="decimal" autocomplete="off" :aria-describedby="describedBy">
        </GwField>
      </div>

      <GwField v-slot="{ id }" label="Expires" :error="apiField === 'expiry' ? apiError : null">
        <GwSelect :id="id" v-model="form.expiry" :options="expiry" />
      </GwField>

      <p v-if="apiError && !apiField" class="form-error" role="alert">{{ apiError.message }} <span class="fix">{{ apiError.fix }}</span></p>
    </form>
    <template v-if="!created" #footer>
      <GwButton variant="primary" type="submit" form="token-form" :busy="busy">Make token</GwButton>
    </template>
  </GwPanel>
</template>
