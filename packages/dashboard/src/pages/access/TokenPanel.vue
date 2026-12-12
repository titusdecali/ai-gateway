<script setup lang="ts">
import { t } from '../../i18n'
import { computed, ref, watch } from 'vue'
import { api, ApiError, TIERS, type Namespace, type NewGatewayToken, type User } from '../../api'
import GwButton from '../../components/GwButton.vue'
import GwCopy from '../../components/GwCopy.vue'
import GwField from '../../components/GwField.vue'
import GwKeyMap from '../../components/GwKeyMap.vue'
import GwKeyReveal from '../../components/GwKeyReveal.vue'
import GwPanel from '../../components/GwPanel.vue'
import GwSelect, { type GwOption } from '../../components/GwSelect.vue'
import { session } from '../../session'
import { APP_NAME, buildTokenRequest, expiryOptions, namespaceListText, tokenExample, parseList, type TokenContext, type TokenForm } from '../../token-form'
import { TIER_NOTE, tierName } from '../../models-logic'

// The "New access key" form, and what follows it.
// 1. The form. A small picture first shows the idea: one key per part of a product, each with its own
//    model choice and spending limit. An admin picks a person (with a label) or an automated app (its name
//    is the label), the apps as chips, with a new app made in place, and the model choices.
//    Apps by pattern and expiry wait under "More limits", because most keys keep the defaults.
//    An engineer makes their own key and sees the limits of their grant.
// 2. The answer. The new key shows once, with the gateway address and a curl line that runs as pasted.
//    It lives in this component's state only. Closing the panel erases it: no storage, no URL.
// Spending limits are not set here: they live on the Alerts and limits page, where they also email. The form links there.
const props = withDefaults(defineProps<{
  open: boolean
  ctx: TokenContext
  users: Array<User & { disabled?: boolean }>
  knownNamespaces: string[]
  grant: { allowedNamespaces: string[]; allowedTiers: string[] | null; maxTtlHours: number } | null
  /** Apps to start with, from an app's "New access key for this app" link. Empty means the default. */
  startApps?: string[]
}>(), { startApps: () => [] })
const emit = defineEmits<{ close: []; created: []; appAdded: [name: string] }>()

const isAdmin = computed(() => props.ctx.role === 'admin')
// A person's key lasts 30 days by default. An automated app's key has no end: an app that silently
// stops a month later is worse than a key someone revokes on purpose.
const PERSON_EXPIRY = '720'

/** The apps a new key starts with: the linked app, else every app (an admin) or the whole grant (an engineer). */
function startNamespaces(): string {
  if (props.startApps.length) return props.startApps.join(', ')
  return isAdmin.value ? '*' : (props.grant?.allowedNamespaces ?? []).join(', ')
}

function blank(): TokenForm {
  return {
    actorType: 'human', actorId: props.ctx.userId, ownerId: null, label: '', namespaces: startNamespaces(), tiers: props.ctx.grantTiers ? [...props.ctx.grantTiers] : [],
    models: '', dailyCap: '', monthlyCap: '', expiry: isAdmin.value ? PERSON_EXPIRY : 'default',
  }
}

const form = ref<TokenForm>(blank())
const errors = ref<Record<string, string | undefined>>({})
const apiError = ref<ApiError | null>(null)
const busy = ref(false)
// The one place the token value lives. Set after the gateway answers, cleared when the panel closes.
const created = ref<{ token: string; example: string; label: string; actorId: string; expiresAt: number | null; oneApp: boolean; allowedTiers: string[] | null } | null>(null)

watch(() => props.open, (open) => { if (open) reset() })

function reset() {
  form.value = blank()
  errors.value = {}
  apiError.value = null
  created.value = null
  onNewAppCancel()
}

// The gateway's refusal names the thing that is wrong. Show it next to that control when it can be told, else under the button.
const apiField = computed<'namespaces' | 'tiers' | 'expiry' | null>(() => {
  const m = apiError.value?.message ?? ''
  if (/namespace/i.test(m)) return 'namespaces'
  if (/tier/i.test(m)) return 'tiers'
  if (/hours|lifetime/i.test(m)) return 'expiry'
  return null
})
// "More limits" opens by itself when something inside it needs a fix.
const moreOpen = computed(() => apiField.value === 'expiry')

const personOptions = computed<GwOption[]>(() => props.users.filter((u) => !u.disabled).map((u) => ({ value: u.id, label: u.name, hint: u.email })))
const expiry = computed<GwOption[]>(() => expiryOptions(props.ctx.role, props.ctx.grantMaxHours).map((o) => ({ value: o.value, label: o.label })))
const chosenApps = computed(() => parseList(form.value.namespaces))
/** The app chips: "All apps" and each registered app for an admin; the grant's own apps for an engineer. Typed patterns show too. */
const appChips = computed(() => {
  const base = isAdmin.value ? ['*', ...props.knownNamespaces, ...addedApps.value] : props.grant?.allowedNamespaces ?? []
  return [...new Set([...base, ...chosenApps.value])]
})
const tierChoices = computed(() => (props.ctx.grantTiers ?? [...TIERS]))
/** The matching tier's own one-line note, the same words the Models > Tiers tab shows. */
function tierNote(tier: string): string {
  return TIER_NOTE[tier] ? t(TIER_NOTE[tier]!) : ''
}
function chipText(n: string): string { return n === '*' ? t('Any app') : n }

// A new app, made here when the one this key is for does not exist yet. It is the same app the
// Apps tab makes: a short name each call carries. Once made, it is chosen for this key.
const addingApp = ref(false)
const newApp = ref('')
const newAppError = ref<string | null>(null)
const newAppBusy = ref(false)
const addedApps = ref<string[]>([])
function onNewApp() { addingApp.value = true }
function onNewAppCancel() {
  addingApp.value = false
  newApp.value = ''
  newAppError.value = null
}
async function onNewAppSave() {
  const name = newApp.value.trim()
  if (!APP_NAME.test(name)) { newAppError.value = t('Use lowercase letters, digits and dashes, with up to 5 parts joined by dots, such as billing.invoices.'); return }
  if (appChips.value.includes(name)) { newAppError.value = t('An app with this short name exists. Choose another.'); return }
  newAppBusy.value = true
  newAppError.value = null
  try {
    await api<Namespace>('/namespaces', { body: { name } })
    addedApps.value = [...addedApps.value, name]
    // The new app replaces "Any app": a key made right after naming an app is for that app.
    const now = chosenApps.value.filter((x) => x !== '*')
    form.value.namespaces = [...now, name].join(', ')
    emit('appAdded', name)
    onNewAppCancel()
  } catch (e) {
    if (e instanceof ApiError) newAppError.value = `${e.message} ${e.fix}`.trim()
    else throw e
  } finally {
    newAppBusy.value = false
  }
}

/** The Alerts form for a new spending limit on this caller. Without a caller yet, the plain form. */
function limitLink(actorId: string) {
  return { path: '/alerts', query: actorId ? { rule: 'new', kind: 'cap', actor: actorId } : { rule: 'new', kind: 'cap' } }
}
const formLimitLink = computed(() => limitLink(form.value.actorId.trim()))
const madeLimitLink = computed(() => limitLink(created.value?.actorId ?? ''))

function onActor(type: 'human' | 'agent') {
  form.value.actorType = type
  form.value.actorId = type === 'human' ? props.ctx.userId : ''
  form.value.ownerId = type === 'agent' ? props.ctx.userId : null
  form.value.expiry = type === 'agent' ? 'never' : PERSON_EXPIRY
}
function onOwner(v: string) { form.value.ownerId = v }
function onChip(n: string) {
  const now = chosenApps.value.filter((x) => x !== '*')
  let next: string[]
  if (n === '*') next = ['*']
  else next = now.includes(n) ? now.filter((x) => x !== n) : [...now, n]
  // Nothing chosen goes back to every app for an admin. An engineer is told to choose one.
  if (next.length === 0 && isAdmin.value) next = ['*']
  form.value.namespaces = next.join(', ')
}
function onTier(tier: string, e: Event) {
  const on = (e.target as HTMLInputElement).checked
  form.value.tiers = on ? [...form.value.tiers, tier] : form.value.tiers.filter((t) => t !== tier)
}

/** A label for a key left without one: "<person>'s key", or the automated app's name. */
function defaultLabel(): string {
  if (isAdmin.value && form.value.actorType === 'agent') return form.value.actorId.trim()
  const id = isAdmin.value ? form.value.actorId : props.ctx.userId
  const name = props.users.find((u) => u.id === id)?.name ?? (id === props.ctx.userId ? session.state?.user?.name : undefined)
  return name ? t("{name}'s key", { name }) : ''
}

async function onSubmit() {
  const filled = { ...form.value, label: form.value.label.trim() || defaultLabel() }
  const r = buildTokenRequest(filled, props.ctx)
  if (!r.ok) { errors.value = r.errors; return }
  errors.value = {}
  busy.value = true
  apiError.value = null
  try {
    const made = await api<NewGatewayToken>(r.path, { body: r.body })
    created.value = {
      token: made.token, label: made.label, actorId: made.actor_id, expiresAt: made.expires_at, allowedTiers: made.allowed_tiers,
      oneApp: made.allowed_namespaces.length === 1 && !made.allowed_namespaces[0]!.includes('*'),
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
    :open="open" :title="created ? t('Your new access key') : t('New access key')" :description="created ? '' : isAdmin ? t('An access key is what a caller holds to use the gateway.') : t('An access key for you, inside your grant.')" @close="onClose"
  >
    <div v-if="created" class="reveal">
      <GwKeyReveal :token="created.token" :title="created.label" :expires-at="created.expiresAt" :one-app="created.oneApp" :allowed-tiers="created.allowedTiers" />
      <p v-if="isAdmin"><RouterLink class="card-link" :to="madeLimitLink">{{ t('Set a spending limit for this key') }}</RouterLink></p>
      <div>
        <p class="muted example-label">{{ t('Try it. This call runs as pasted.') }}</p>
        <pre class="code-block" tabindex="0" :aria-label="t('A curl call that uses the new access key')">{{ created.example }}</pre>
        <div class="form-actions"><GwCopy :text="created.example" :label="t('Copy curl')" /></div>
      </div>
      <div class="form-actions"><GwButton variant="primary" @click="onClose">{{ t('Done') }}</GwButton></div>
    </div>

    <form v-else id="token-form" class="panel-form" novalidate @submit.prevent="onSubmit">
      <p v-if="!isAdmin && grant" class="grant-sum">
        {{ t('Your grant: apps {namespaces}; {tiers}; access keys last up to {hours} hours.', { namespaces: namespaceListText(grant.allowedNamespaces), tiers: grant.allowedTiers ? t('model choices {tiers}', { tiers: grant.allowedTiers.map(tierName).join(', ') }) : t('all model choices'), hours: grant.maxTtlHours }) }}
      </p>

      <GwKeyMap v-if="isAdmin" />

      <template v-if="isAdmin">
        <div class="segmented" role="group" :aria-label="t('Who the access key is for')">
          <button type="button" :aria-pressed="form.actorType === 'human'" @click="onActor('human')">{{ t('A person') }}</button>
          <button type="button" :aria-pressed="form.actorType === 'agent'" @click="onActor('agent')">{{ t('An automated app') }}</button>
        </div>
        <GwField v-if="form.actorType === 'human'" v-slot="{ id }" :label="t('Person')" :hint="t('The calls are logged under this person.')" :error="errors.actorId">
          <GwSelect :id="id" v-model="form.actorId" :options="personOptions" :placeholder="t('Choose a person')" />
        </GwField>
        <template v-else>
          <GwField v-slot="{ id, describedBy }" :label="t('Automated app name')" :hint="t('The part of your product that uses this key, such as support-chat. Its calls, spend and limits show under this name.')" :error="errors.actorId">
            <input :id="id" v-model="form.actorId" class="input" autocomplete="off" maxlength="200" :aria-describedby="describedBy">
          </GwField>
          <GwField v-slot="{ id }" :label="t('Owner')" :hint="t('The person who answers for this automated app.')" :error="errors.ownerId">
            <GwSelect :id="id" :model-value="form.ownerId" :options="personOptions" :placeholder="t('Choose the owner')" @update:model-value="onOwner" />
          </GwField>
        </template>
      </template>

      <GwField v-if="!isAdmin || form.actorType === 'human'" v-slot="{ id, describedBy }" :label="t('What this key is for (optional)')" :hint="t('Such as laptop or nightly job, so you can tell this key from the others. Empty uses the person\'s name.')" :error="errors.label">
        <input :id="id" v-model="form.label" class="input" autocomplete="off" maxlength="200" :aria-describedby="describedBy">
      </GwField>

      <fieldset class="fieldset">
        <legend>{{ t('Apps it can call') }}</legend>
        <div class="chips app-chips">
          <button v-for="n in appChips" :key="n" type="button" class="chip" :aria-pressed="chosenApps.includes(n)" @click="onChip(n)">{{ chipText(n) }}</button>
          <button v-if="isAdmin && !addingApp" type="button" class="chip new-app" @click="onNewApp">+ {{ t('New app') }}</button>
        </div>
        <div v-if="addingApp" class="new-app-row">
          <input
            v-model="newApp" class="input mono-input" autocomplete="off" spellcheck="false" maxlength="200" placeholder="support-chat"
            :aria-label="t('Short name for the new app')" :aria-invalid="newAppError ? 'true' : undefined" @keydown.enter.prevent="onNewAppSave"
          >
          <GwButton :busy="newAppBusy" @click="onNewAppSave">{{ t('Add app') }}</GwButton>
          <GwButton variant="ghost" @click="onNewAppCancel">{{ t('Cancel') }}</GwButton>
        </div>
        <p v-if="newAppError" class="form-error" role="alert">{{ newAppError }}</p>
        <p v-if="errors.namespaces" class="form-error" role="alert">{{ errors.namespaces }}</p>
        <p v-else-if="apiField === 'namespaces' && apiError" class="form-error" role="alert">{{ apiError.message }} <span class="fix">{{ apiError.fix }}</span></p>
        <p v-else-if="isAdmin" class="muted hint-line">{{ chosenApps.includes('*') ? t('An app is the short name each call carries. Any app includes apps added later.') : t('Calls that name any other app are refused.') }}</p>
      </fieldset>

      <fieldset class="fieldset">
        <legend>{{ t('Model choices') }}</legend>
        <div class="check-grid">
          <label v-for="tier in tierChoices" :key="tier">
            <input type="checkbox" :checked="form.tiers.includes(tier)" @change="onTier(tier, $event)">
            <span>{{ tierName(tier) }}<span v-if="tierNote(tier)" class="tier-hint"> · {{ tierNote(tier) }}</span></span>
          </label>
        </div>
        <p v-if="errors.tiers" class="form-error" role="alert">{{ errors.tiers }}</p>
        <p v-else-if="apiField === 'tiers' && apiError" class="form-error" role="alert">{{ apiError.message }} <span class="fix">{{ apiError.fix }}</span></p>
        <p v-else class="muted hint-line">{{ ctx.grantTiers ? t('Choose from the model choices your grant allows.') : t('None chosen means every model choice.') }}</p>
      </fieldset>

      <details class="more" :open="moreOpen">
        <summary>{{ t('More limits') }}</summary>
        <div class="panel-form">
          <GwField v-slot="{ id, describedBy }" :label="t('Apps by pattern')" :hint="t('Separate with commas. billing.* allows billing and everything under it.')">
            <input :id="id" v-model="form.namespaces" class="input mono-input" autocomplete="off" spellcheck="false" :aria-describedby="describedBy" placeholder="billing.*, support.chat">
          </GwField>

          <GwField v-slot="{ id }" :label="t('Expires')" :error="apiField === 'expiry' ? apiError : null">
            <GwSelect :id="id" v-model="form.expiry" :options="expiry" />
          </GwField>

          <p class="hint-line">
            <RouterLink v-if="isAdmin" class="card-link" :to="formLimitLink">{{ t('Set a spending limit for this key') }}</RouterLink>
            <span v-else class="muted">{{ t('An admin sets spending limits on the Alerts and limits page.') }}</span>
          </p>
        </div>
      </details>

      <p v-if="apiError && !apiField" class="form-error" role="alert">{{ apiError.message }} <span class="fix">{{ apiError.fix }}</span></p>
    </form>
    <template v-if="!created" #footer>
      <GwButton variant="primary" type="submit" form="token-form" :busy="busy">{{ t('Make access key') }}</GwButton>
    </template>
  </GwPanel>
</template>

<style scoped>
.app-chips { margin-top: 0; }
.chip[aria-pressed="true"] { border-color: var(--text); box-shadow: inset 0 0 0 1px var(--text); font-weight: 600; }
.more summary { cursor: pointer; color: var(--muted); }
.more[open] summary { margin-bottom: 16px; }
.mono-input { font-family: var(--font-mono); }
.new-app { border-style: dashed; color: var(--muted); }
.new-app-row { display: flex; gap: 8px; margin-top: 8px; }
.new-app-row .input { flex: 1; min-width: 0; }
</style>
