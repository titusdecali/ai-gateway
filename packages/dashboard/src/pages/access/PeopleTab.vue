<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { api, ApiError, TIERS, type Page, type Role, type User } from '../../api'
import GwButton from '../../components/GwButton.vue'
import GwField from '../../components/GwField.vue'
import GwPanel from '../../components/GwPanel.vue'
import GwSelect, { type GwOption } from '../../components/GwSelect.vue'
import GwTable, { type GwColumn } from '../../components/GwTable.vue'
import { plural, shortTime } from '../../format'
import { buildGrantRequest, personTint } from '../../grant-form'
import { toast } from '../../toast'
import { useLoad } from '../../use-load'

// People: who signs in to this dashboard, and the grant that sets what each engineer's own tokens may
// use. Admin only. The role says what a person may change. The grant says what their tokens may reach.
const props = defineProps<{ userId: string }>()

type Person = User & { created_at: number; disabled: boolean }
const list = useLoad(() => api<Page<Person>>('/users', { query: { limit: 200 } }))
const rows = computed(() => list.data.value?.items ?? [])
const activeCount = computed(() => rows.value.filter((p) => !p.disabled).length)

const ROLE_OPTIONS: GwOption[] = [
  { value: 'admin', label: 'Admin', hint: 'Changes everything' },
  { value: 'engineer', label: 'Engineer', hint: 'Makes their own tokens' },
  { value: 'viewer', label: 'Viewer', hint: 'Reads the dashboard' },
]
const ROLE_LABEL: Record<string, string> = { admin: 'Admin', engineer: 'Engineer', viewer: 'Viewer' }

const columns: GwColumn<Person>[] = [
  { key: 'name', label: 'Person', phone: 'main', width: '30%' },
  { key: 'email', label: 'Email' },
  { key: 'role', label: 'Role', phone: 'main', format: (p) => ROLE_LABEL[p.role] ?? p.role },
  { key: 'disabled', label: 'State', format: (p) => (p.disabled ? 'Signed out for good' : 'Active') },
]

// ---- invite
const inviting = ref(false)
const invite = ref<{ email: string; name: string; role: Role }>({ email: '', name: '', role: 'engineer' })
const inviteErrors = ref<Partial<Record<'email' | 'name', string>>>({})
const inviteError = ref<ApiError | null>(null)
const inviteBusy = ref(false)

function onInvite() { invite.value = { email: '', name: '', role: 'engineer' }; inviteErrors.value = {}; inviteError.value = null; inviting.value = true }
function onInviteClose() { inviting.value = false }
function onInviteRole(v: string) { invite.value.role = v as Role }
async function onInviteSubmit() {
  const email = invite.value.email.trim()
  const name = invite.value.name.trim()
  inviteErrors.value = {
    email: /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) ? undefined : 'Type the email address the person signs in with.',
    name: name ? undefined : 'Type the name to show in the dashboard.',
  }
  if (inviteErrors.value.email || inviteErrors.value.name) return
  inviteBusy.value = true
  inviteError.value = null
  try {
    await api('/users', { body: { email, name, role: invite.value.role } })
    inviting.value = false
    toast(`Added ${name}. They can sign in with ${email}.`)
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
  if (await patch({ role: role.value })) roleMsg.value = `Saved. ${open.value?.name} is ${ROLE_LABEL[role.value]?.toLowerCase()} now. Their open sessions ended, so they sign in again.`
  roleBusy.value = false
}
async function onToggleDisabled() {
  if (!open.value) return
  stateBusy.value = true
  const turnOff = !open.value.disabled
  if (await patch({ disabled: turnOff })) roleMsg.value = turnOff ? 'Turned off. They are signed out and cannot sign in.' : 'Turned on. They can sign in again.'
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
    grantMsg.value = `Saved. ${open.value.name}'s own tokens may use ${r.body.allowedNamespaces.join(', ')}, ${r.body.allowedTiers ? r.body.allowedTiers.join(', ') : 'every tier'}, for up to ${r.body.maxTtlHours} hours.`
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
  <section aria-label="People">
    <div class="count-row">
      <p class="muted" role="status" aria-live="polite">
        <template v-if="list.loading.value && !list.data.value">Loading the people.</template>
        <template v-else>{{ plural(activeCount, 'person', 'people') }} can sign in.</template>
      </p>
      <GwButton variant="primary" @click="onInvite">Add a person</GwButton>
    </div>

    <div class="with-aside">
    <GwTable
      :columns="columns" :rows="rows" :loading="list.loading.value && !list.data.value" :error="list.error.value" caption="People who can sign in" selectable
      empty-text="No one yet." :loading-rows="4" :phone-sub="(p: Person) => [p.email, p.disabled ? 'turned off' : 'active']" @select="onSelect" @retry="onRetry"
    >
      <template #cell-name="{ row }">
        <span class="person"><span class="avatar" :style="{ background: personTint(row.name) }" aria-hidden="true">{{ initial(row) }}</span><span>{{ row.name }}<span v-if="row.id === userId" class="muted"> (you)</span></span></span>
      </template>
      <template #cell-role="{ row }"><span class="pill">{{ ROLE_LABEL[row.role] ?? row.role }}</span></template>
      <template #cell-disabled="{ row }"><span class="pill" :class="{ pos: !row.disabled }">{{ row.disabled ? 'Turned off' : 'Active' }}</span></template>
    </GwTable>
    <aside class="panel aside">
      <h2 class="block-title">What each role can do</h2>
      <dl class="roles">
        <dt>Admin</dt><dd>Changes everything: keys, models, people, rules.</dd>
        <dt>Engineer</dt><dd>Makes their own tokens, inside the grant you set. Reads Models.</dd>
        <dt>Viewer</dt><dd>Reads the Overview and the Logs. Changes nothing.</dd>
      </dl>
    </aside>
    </div>

    <GwPanel :open="inviting" title="Add a person" description="They sign in with a code sent to this email, or with single sign-on if it is set up." @close="onInviteClose">
      <form class="panel-form" novalidate @submit.prevent="onInviteSubmit">
        <GwField v-slot="{ id, describedBy }" label="Email" :error="inviteErrors.email">
          <input :id="id" v-model="invite.email" class="input" type="email" autocomplete="off" :aria-describedby="describedBy">
        </GwField>
        <GwField v-slot="{ id, describedBy }" label="Name" :error="inviteErrors.name">
          <input :id="id" v-model="invite.name" class="input" autocomplete="off" maxlength="100" :aria-describedby="describedBy">
        </GwField>
        <GwField v-slot="{ id }" label="Role" hint="An engineer also needs a token grant, which you set after adding them.">
          <GwSelect :id="id" :model-value="invite.role" :options="ROLE_OPTIONS" @update:model-value="onInviteRole" />
        </GwField>
        <p v-if="inviteError" class="form-error" role="alert">{{ inviteError.message }} <span class="fix">{{ inviteError.fix }}</span></p>
        <div class="form-actions"><GwButton variant="primary" type="submit" :busy="inviteBusy">Add person</GwButton></div>
      </form>
    </GwPanel>

    <GwPanel :open="open !== null" :title="open?.name ?? ''" :description="open ? `${open.email}. Added ${shortTime(open.created_at)}.` : ''" @close="onPanelClose">
      <template v-if="open">
        <section class="block" aria-labelledby="p-role">
          <h3 id="p-role">Role</h3>
          <form class="panel-form" novalidate @submit.prevent="onSaveRole">
            <GwField v-slot="{ id }" label="Role" hint="Admins change everything. Engineers make their own tokens. Viewers read.">
              <GwSelect :id="id" :model-value="role" :options="ROLE_OPTIONS" @update:model-value="onRole" />
            </GwField>
            <div class="form-actions">
              <GwButton variant="outline" type="submit" :busy="roleBusy" :disabled="role === open.role">Save role</GwButton>
              <GwButton :variant="open.disabled ? 'outline' : 'danger'" :busy="stateBusy" :disabled="isSelf && !open.disabled" @click="onToggleDisabled">
                {{ open.disabled ? 'Turn on' : 'Turn off sign-in' }}
              </GwButton>
            </div>
            <p v-if="isSelf" class="muted">This is you. You cannot turn off your own sign-in.</p>
            <p v-if="personError" class="form-error" role="alert">{{ personError.message }} <span class="fix">{{ personError.fix }}</span></p>
            <p class="saved" role="status" aria-live="polite">{{ roleMsg }}</p>
          </form>
        </section>

        <section class="block" aria-labelledby="p-grant">
          <h3 id="p-grant">Token grant</h3>
          <p class="muted">What this person's own tokens may reach. Without a grant, an engineer cannot make a token. Saving replaces the old grant.</p>
          <form class="panel-form" novalidate @submit.prevent="onSaveGrant">
            <p v-if="grantLoading" class="muted" role="status">Loading the grant.</p>
            <p v-else-if="!hasGrant" class="notice" role="status">No grant yet. Set one so this person can make tokens.</p>
            <GwField v-slot="{ id, describedBy }" label="Namespaces" hint="Separate with commas. * allows every namespace." :error="grantErrors.namespaces">
              <input :id="id" v-model="grant.namespaces" class="input" autocomplete="off" spellcheck="false" :aria-describedby="describedBy" placeholder="billing.*, support.chat">
            </GwField>
            <fieldset class="fieldset">
              <legend>Tiers</legend>
              <div class="check-grid">
                <label v-for="t in TIERS" :key="t"><input type="checkbox" :checked="grant.tiers.includes(t)" @change="onTier(t, $event)">{{ t }}</label>
              </div>
              <p class="muted hint-line">None chosen means every tier.</p>
            </fieldset>
            <GwField v-slot="{ id, describedBy }" label="Longest token life, in hours" hint="168 is 7 days." :error="grantErrors.maxHours">
              <input :id="id" v-model="grant.maxHours" class="input num-input" inputmode="numeric" autocomplete="off" :aria-describedby="describedBy">
            </GwField>
            <p v-if="grantError" class="form-error" role="alert">{{ grantError.message }} <span class="fix">{{ grantError.fix }}</span></p>
            <p class="saved" role="status" aria-live="polite">{{ grantMsg }}</p>
            <div class="form-actions"><GwButton variant="outline" type="submit" :busy="grantBusy">Save grant</GwButton></div>
          </form>
        </section>
      </template>
    </GwPanel>
  </section>
</template>
