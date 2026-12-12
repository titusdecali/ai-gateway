<script setup lang="ts">
import { t } from '../../i18n'
import { computed, ref, watch } from 'vue'
import { api, ApiError, TIERS, type Page, type Role, type User } from '../../api'
import GwButton from '../../components/GwButton.vue'
import GwField from '../../components/GwField.vue'
import GwPanel from '../../components/GwPanel.vue'
import GwSelect, { type GwOption } from '../../components/GwSelect.vue'
import GwTable, { type GwColumn } from '../../components/GwTable.vue'
import { plural, shortTime } from '../../format'
import GwCopy from '../../components/GwCopy.vue'
import { buildGrantRequest, DEFAULT_GRANT, nameFromEmail, personTint } from '../../grant-form'
import { session } from '../../session'
import { tierName } from '../../models-logic'
import { namespaceListText } from '../../token-form'
import { useLoad } from '../../use-load'

// People: who signs in to this dashboard, and the grant that sets what each engineer's own tokens may
// use. Admin only. The role says what a person may change. The grant says what their tokens may reach.
const props = defineProps<{ userId: string }>()

type Person = User & { created_at: number; disabled: boolean }
const list = useLoad(() => api<Page<Person>>('/users', { query: { limit: 200 } }))
const rows = computed(() => list.data.value?.items ?? [])
const activeCount = computed(() => rows.value.filter((p) => !p.disabled).length)

const ROLE_OPTIONS = computed<GwOption[]>(() => [
  { value: 'admin', label: t('Admin'), hint: t('Changes everything') },
  { value: 'engineer', label: t('Engineer'), hint: t('Makes their own access keys') },
  { value: 'viewer', label: t('Viewer'), hint: t('Reads the dashboard') },
])
const ROLE_LABEL: Record<string, string> = { admin: 'Admin', engineer: 'Engineer', viewer: 'Viewer' }
/** The role's name in the current language. A role the page does not know shows as it is. */
function roleText(role: string): string { return ROLE_LABEL[role] ? t(ROLE_LABEL[role]) : role }

const columns = computed<GwColumn<Person>[]>(() => [
  { key: 'name', label: t('Person'), phone: 'main', width: '30%' },
  { key: 'email', label: t('Email') },
  { key: 'role', label: t('Role'), phone: 'main', format: (p) => roleText(p.role) },
  { key: 'disabled', label: t('State'), format: (p) => (p.disabled ? t('Signed out for good') : t('Active')) },
])
/** The phone's second line: the email, and the state only when it is not the normal one. */
function phoneSub(p: Person): string[] {
  return p.disabled ? [p.email, t('turned off')] : [p.email]
}

// ---- invite. Only the email is typed: the name is made from it (and can be changed), and an engineer
// gets a default grant at once, so they can make an access key without a second visit here.
const inviting = ref(false)
const invite = ref<{ email: string; name: string; role: Role }>({ email: '', name: '', role: 'engineer' })
// The name follows the email until the admin types a name of their own.
const nameTouched = ref(false)
const inviteErrors = ref<Partial<Record<'email' | 'name', string>>>({})
const inviteError = ref<ApiError | null>(null)
const inviteBusy = ref(false)
// After adding: who was added, and the grant result for an engineer. The panel then shows the sign-in message.
const added = ref<{ name: string; email: string; grantError: ApiError | null } | null>(null)
const dashboardAddress = typeof location === 'undefined' ? '' : `${location.origin}/admin`
const emailDelivery = computed(() => session.state?.signIn.emailDelivery ?? false)
const message = computed(() => (added.value
  ? t('Sign in to our AI Gateway at {address} with {email}. You get a one-time sign-in code.', { address: dashboardAddress, email: added.value.email })
  : ''))

function onInvite() {
  invite.value = { email: '', name: '', role: 'engineer' }
  nameTouched.value = false
  inviteErrors.value = {}
  inviteError.value = null
  added.value = null
  inviting.value = true
}
function onInviteClose() { inviting.value = false }
function onInviteRole(v: string) { invite.value.role = v as Role }
function onInviteEmail(e: Event) {
  invite.value.email = (e.target as HTMLInputElement).value
  if (!nameTouched.value) invite.value.name = nameFromEmail(invite.value.email)
}
function onInviteName(e: Event) {
  nameTouched.value = true
  invite.value.name = (e.target as HTMLInputElement).value
}
async function onInviteSubmit() {
  const email = invite.value.email.trim()
  const name = invite.value.name.trim() || nameFromEmail(email)
  inviteErrors.value = {
    email: /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) ? undefined : t('Type the email address the person signs in with.'),
    name: name ? undefined : t('Type the name to show in the dashboard.'),
  }
  if (inviteErrors.value.email || inviteErrors.value.name) return
  inviteBusy.value = true
  inviteError.value = null
  try {
    const person = await api<Person>('/users', { body: { email, name, role: invite.value.role } })
    let grantError: ApiError | null = null
    if (invite.value.role === 'engineer') {
      try {
        await api(`/users/${encodeURIComponent(person.id)}/grant`, { method: 'PUT', body: DEFAULT_GRANT })
      } catch (e) {
        if (e instanceof ApiError) grantError = e
        else throw e
      }
    }
    added.value = { name, email, grantError }
    await list.reload()
  } catch (e) {
    if (e instanceof ApiError) inviteError.value = e
    else throw e
  } finally {
    inviteBusy.value = false
  }
}

// ---- one person
const open = ref<Person | null>(null)
const role = ref<Role>('viewer')
const roleBusy = ref(false)
const roleMsg = ref('')
const stateBusy = ref(false)
const personError = ref<ApiError | null>(null)
const grant = ref({ namespaces: '', tiers: [] as string[], maxHours: '24' })
const hasGrant = ref(false)
const grantLoading = ref(false)
const grantBusy = ref(false)
const grantErrors = ref<Partial<Record<'namespaces' | 'maxHours', string>>>({})
const grantError = ref<ApiError | null>(null)
const grantMsg = ref('')

// Keyed on the id: a save replaces the object, and that must not reset the form or its result lines.
watch(() => open.value?.id, async () => {
  const p = open.value
  if (!p) return
  role.value = p.role
  roleMsg.value = ''
  personError.value = null
  grantErrors.value = {}
  grantError.value = null
  grantMsg.value = ''
  grant.value = { namespaces: '', tiers: [], maxHours: '24' }
  hasGrant.value = false
  grantLoading.value = true
  try {
    const r = await api<{ grant: { allowedNamespaces: string[]; allowedTiers: string[] | null; maxTtlHours: number } | null }>(`/users/${encodeURIComponent(p.id)}/grant`)
    if (r.grant) {
      hasGrant.value = true
      grant.value = { namespaces: r.grant.allowedNamespaces.join(', '), tiers: r.grant.allowedTiers ?? [], maxHours: String(r.grant.maxTtlHours) }
    }
  } catch (e) {
    if (e instanceof ApiError) grantError.value = e
    else throw e
  } finally {
    grantLoading.value = false
  }
})

function onSelect(p: Person) { open.value = p }
function onPanelClose() { open.value = null }
function onRole(v: string) { role.value = v as Role }

async function patch(body: { role?: Role; disabled?: boolean }): Promise<boolean> {
  if (!open.value) return false
  personError.value = null
  try {
    const updated = await api<Person>(`/users/${encodeURIComponent(open.value.id)}`, { method: 'PATCH', body })
    open.value = { ...open.value, ...updated }
    await list.reload()
    return true
  } catch (e) {
    if (e instanceof ApiError) personError.value = e
    else throw e
    return false
  }
}

async function onSaveRole() {
  roleBusy.value = true
  roleMsg.value = ''
  if (await patch({ role: role.value })) roleMsg.value = t('Saved. {name} is {role} now. Their open sessions ended, so they sign in again.', { name: open.value?.name ?? '', role: t(role.value) })
  roleBusy.value = false
}
async function onToggleDisabled() {
  if (!open.value) return
  stateBusy.value = true
  const turnOff = !open.value.disabled
  if (await patch({ disabled: turnOff })) roleMsg.value = turnOff ? t('Turned off. They are signed out and cannot sign in.') : t('Turned on. They can sign in again.')
  stateBusy.value = false
}

function onTier(tier: string, e: Event) {
  const on = (e.target as HTMLInputElement).checked
  grant.value.tiers = on ? [...grant.value.tiers, tier] : grant.value.tiers.filter((t) => t !== tier)
}
async function onSaveGrant() {
  if (!open.value) return
  const r = buildGrantRequest({ namespaces: grant.value.namespaces, tiers: grant.value.tiers, maxHours: grant.value.maxHours })
  if (!r.ok) { grantErrors.value = r.errors; return }
  grantErrors.value = {}
  grantBusy.value = true
  grantError.value = null
  grantMsg.value = ''
  try {
    await api(`/users/${encodeURIComponent(open.value.id)}/grant`, { method: 'PUT', body: r.body })
    hasGrant.value = true
    grantMsg.value = t('Saved. {name}\'s own access keys may use {namespaces}, {tiers}, for up to {hours} hours.', { name: open.value.name, namespaces: namespaceListText(r.body.allowedNamespaces), tiers: r.body.allowedTiers ? r.body.allowedTiers.map(tierName).join(', ') : t('every model choice'), hours: r.body.maxTtlHours })
  } catch (e) {
    if (e instanceof ApiError) grantError.value = e
    else throw e
  } finally {
    grantBusy.value = false
  }
}
function onRetry() { void list.reload() }
const isSelf = computed(() => open.value?.id === props.userId)
const initial = (p: Person) => (p.name.trim()[0] ?? '?').toUpperCase()
</script>

<template>
  <section :aria-label="t('People')">
    <div class="count-row">
      <p class="muted" role="status" aria-live="polite">
        <template v-if="list.loading.value && !list.data.value">{{ t('Loading the people.') }}</template>
        <template v-else>{{ t('{people} can sign in.', { people: plural(activeCount, 'person', 'people') }) }}</template>
      </p>
      <GwButton variant="primary" @click="onInvite">{{ t('Add a person') }}</GwButton>
    </div>

    <div class="with-aside">
    <GwTable
      :columns="columns" :rows="rows" :loading="list.loading.value && !list.data.value" :error="list.error.value" :caption="t('People who can sign in')" selectable
      :empty-text="t('No one yet. People listed here sign in to this dashboard.')" :loading-rows="4" :phone-sub="phoneSub" @select="onSelect" @retry="onRetry"
    >
      <template #cell-name="{ row }">
        <span class="person"><span class="avatar" :style="{ background: personTint(row.name) }" aria-hidden="true">{{ initial(row) }}</span><span>{{ row.name }}<span v-if="row.id === userId" class="muted you">{{ t('(you)') }}</span></span></span>
      </template>
      <template #cell-disabled="{ row }">
        <span v-if="row.disabled" class="pill neg">{{ t('Turned off') }}</span>
        <span v-else class="muted">{{ t('Active') }}</span>
      </template>
    </GwTable>
    <aside class="panel aside">
      <h2 class="block-title">{{ t('What each role can do') }}</h2>
      <dl class="roles">
        <dt>{{ t('Admin') }}</dt><dd>{{ t('Changes everything: keys, models, people, rules.') }}</dd>
        <dt>{{ t('Engineer') }}</dt><dd>{{ t('Makes their own access keys, only for the apps you allow. Reads the Models and Alerts pages.') }}</dd>
        <dt>{{ t('Viewer') }}</dt><dd>{{ t('Reads the Overview, Calls and Alerts. Changes nothing.') }}</dd>
      </dl>
    </aside>
    </div>

    <GwPanel :open="inviting" :title="added ? t('Added {name}', { name: added.name }) : t('Add a person')" :description="added ? '' : t('They sign in with a code sent to this email, or with single sign-on if it is set up.')" @close="onInviteClose">
      <div v-if="added" class="panel-form">
        <p>{{ t('Send them this message.') }}</p>
        <p class="message-box">{{ message }}</p>
        <div class="form-actions"><GwCopy :text="message" :label="t('Copy message')" /></div>
        <p v-if="!emailDelivery" class="muted">{{ t('Email is not set up, so their sign-in code is printed in the server log. On Cloudflare: Workers & Pages, then your Worker, then Logs. On Docker: docker compose logs gateway.') }}</p>
        <p v-if="added.grantError" class="form-error" role="alert">{{ t('Their access key limits were not saved. Open them in the list to set them.') }} {{ added.grantError.message }}</p>
        <div class="form-actions"><GwButton variant="primary" @click="onInviteClose">{{ t('Done') }}</GwButton></div>
      </div>
      <form v-else class="panel-form" novalidate @submit.prevent="onInviteSubmit">
        <GwField v-slot="{ id, describedBy }" :label="t('Email')" :error="inviteErrors.email">
          <input :id="id" :value="invite.email" class="input" type="email" autocomplete="off" :aria-describedby="describedBy" @input="onInviteEmail">
        </GwField>
        <GwField v-slot="{ id, describedBy }" :label="t('Name')" :hint="t('Made from the email. Change it if it is wrong.')" :error="inviteErrors.name">
          <input :id="id" :value="invite.name" class="input" autocomplete="off" maxlength="100" :aria-describedby="describedBy" @input="onInviteName">
        </GwField>
        <GwField v-slot="{ id }" :label="t('Role')" :hint="invite.role === 'engineer' ? t('An engineer can make access keys for every app at once. You can narrow that after.') : ''">
          <GwSelect :id="id" :model-value="invite.role" :options="ROLE_OPTIONS" @update:model-value="onInviteRole" />
        </GwField>
        <p v-if="inviteError" class="form-error" role="alert">{{ inviteError.message }} <span class="fix">{{ inviteError.fix }}</span></p>
        <div class="form-actions"><GwButton variant="primary" type="submit" :busy="inviteBusy">{{ t('Add person') }}</GwButton></div>
      </form>
    </GwPanel>

    <GwPanel :open="open !== null" :title="open?.name ?? ''" :description="open ? t('{email}. Added {when}.', { email: open.email, when: shortTime(open.created_at) }) : ''" @close="onPanelClose">
      <template v-if="open">
        <section class="block" aria-labelledby="p-role">
          <h3 id="p-role">{{ t('Role') }}</h3>
          <form class="panel-form" novalidate @submit.prevent="onSaveRole">
            <GwField v-slot="{ id }" :label="t('Role')" :hint="t('Admins change everything. Engineers make their own access keys. Viewers read.')">
              <GwSelect :id="id" :model-value="role" :options="ROLE_OPTIONS" @update:model-value="onRole" />
            </GwField>
            <div class="form-actions">
              <GwButton variant="outline" type="submit" :busy="roleBusy" :disabled="role === open.role">{{ t('Save role') }}</GwButton>
              <GwButton :variant="open.disabled ? 'outline' : 'danger'" :busy="stateBusy" :disabled="isSelf && !open.disabled" @click="onToggleDisabled">
                {{ open.disabled ? t('Turn on') : t('Turn off sign-in') }}
              </GwButton>
            </div>
            <p v-if="isSelf" class="muted">{{ t('This is you. You cannot turn off your own sign-in.') }}</p>
            <p v-if="personError" class="form-error" role="alert">{{ personError.message }} <span class="fix">{{ personError.fix }}</span></p>
            <p class="saved" role="status" aria-live="polite">{{ roleMsg }}</p>
          </form>
        </section>

        <section class="block" aria-labelledby="p-grant">
          <h3 id="p-grant">{{ t('What their access keys may use') }}</h3>
          <p class="muted">{{ t('What this person\'s own access keys may reach. Without this set, an engineer cannot make an access key. Saving replaces what was set before.') }}</p>
          <form class="panel-form" novalidate @submit.prevent="onSaveGrant">
            <p v-if="grantLoading" class="muted" role="status">{{ t('Loading.') }}</p>
            <p v-else-if="!hasGrant" class="callout" role="status">{{ t('Not set yet. Set it so this person can make access keys.') }}</p>
            <GwField v-slot="{ id, describedBy }" :label="t('Apps')" :hint="t('Separate with commas. * allows every app.')" :error="grantErrors.namespaces">
              <input :id="id" v-model="grant.namespaces" class="input" autocomplete="off" spellcheck="false" :aria-describedby="describedBy" placeholder="billing.*, support.chat">
            </GwField>
            <fieldset class="fieldset">
              <legend>{{ t('Model choices') }}</legend>
              <div class="check-grid">
                <label v-for="tier in TIERS" :key="tier"><input type="checkbox" :checked="grant.tiers.includes(tier)" @change="onTier(tier, $event)">{{ tierName(tier) }}</label>
              </div>
              <p class="muted hint-line">{{ t('None chosen means every model choice.') }}</p>
            </fieldset>
            <GwField v-slot="{ id, describedBy }" :label="t('Longest access key life, in hours')" :hint="t('168 is 7 days.')" :error="grantErrors.maxHours">
              <input :id="id" v-model="grant.maxHours" class="input num-input" inputmode="numeric" autocomplete="off" :aria-describedby="describedBy">
            </GwField>
            <p v-if="grantError" class="form-error" role="alert">{{ grantError.message }} <span class="fix">{{ grantError.fix }}</span></p>
            <p class="saved" role="status" aria-live="polite">{{ grantMsg }}</p>
            <div class="form-actions"><GwButton variant="outline" type="submit" :busy="grantBusy">{{ t('Save') }}</GwButton></div>
          </form>
        </section>
      </template>
    </GwPanel>
  </section>
</template>

<style scoped>
/* a leading space in the template is trimmed by the compiler, so the gap is a margin */
.you { margin-left: 4px; }
.message-box { margin: 0; padding: 12px 14px; border: 1px solid var(--border); border-radius: var(--radius-control); background: var(--surface); user-select: all; overflow-wrap: anywhere; }
</style>
