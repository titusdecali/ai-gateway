<script setup lang="ts">
import { t } from '../../i18n'
import { computed, ref } from 'vue'
import { api, type GatewayToken, type Namespace, type Page, type Role, type User } from '../../api'
import GwButton from '../../components/GwButton.vue'
import GwTable, { type GwColumn } from '../../components/GwTable.vue'
import { DASH, money, shortTime } from '../../format'
import { tierName } from '../../models-logic'
import { limitText, type AlertRule } from '../../alert-text'
import { namespaceListText } from '../../token-form'
import { useLoad } from '../../use-load'
import TokenDetail from './TokenDetail.vue'
import TokenPanel from './TokenPanel.vue'

// Access keys: every access key the person may see. An admin sees all of them. An engineer sees
// their own and the agent keys they own. "New access key" opens the form in a side panel, and the
// new key shows once, there, with a curl line that works.
const props = defineProps<{ role: Role; userId: string }>()

interface Grant { allowedNamespaces: string[]; allowedTiers: string[] | null; maxTtlHours: number }

const isAdmin = computed(() => props.role === 'admin')
const tokens = useLoad(() => api<Page<GatewayToken>>('/tokens', { query: { limit: 200 } }))
const users = useLoad(() => (isAdmin.value ? api<Page<User>>('/users', { query: { limit: 200 } }) : Promise.resolve({ items: [], nextCursor: null } as Page<User>)))
const namespaces = useLoad(() => (isAdmin.value ? api<Page<Namespace>>('/namespaces', { query: { limit: 200 } }) : Promise.resolve({ items: [], nextCursor: null } as Page<Namespace>)))
const me = useLoad(() => (isAdmin.value ? Promise.resolve(null) : api<{ grant: Grant | null }>('/me')))
// Spending limits also live on the Alerts page as rules. The column shows those too, so the two pages
// agree. Every role tries to load them; a role the gateway still refuses gets an empty list here
// (useLoad keeps an ApiError quiet in error.value, not thrown), and the column falls back to the
// key's own daily/monthly fields.
const rules = useLoad(() => api<{ rules: AlertRule[] }>('/alert-rules'))

const nameOf = computed(() => new Map((users.data.value?.items ?? []).map((u) => [u.id, u.name])))
const now = Date.now()

type Row = GatewayToken & { state: 'Active' | 'Revoked' | 'Expired' }
const rows = computed<Row[]>(() => (tokens.data.value?.items ?? []).map((t) => ({
  ...t, state: t.revoked_at !== null ? 'Revoked' : t.expires_at !== null && t.expires_at < now ? 'Expired' : 'Active',
})))
const activeCount = computed(() => rows.value.filter((r) => r.state === 'Active').length)

function who(tok: GatewayToken): string {
  if (tok.actor_type === 'human') return tok.actor_id === props.userId ? t('You') : nameOf.value.get(tok.actor_id) ?? t('A person')
  const owner = tok.owner_id === props.userId ? t('you') : nameOf.value.get(tok.owner_id ?? '') ?? t('an owner')
  return t('{agent}, owned by {owner}', { agent: tok.actor_id, owner })
}

/** Spending-limit rules from the Alerts page that cover every call this key makes. A rule on one app is left out. */
function ruleCaps(tok: GatewayToken): AlertRule[] {
  return (rules.data.value?.rules ?? []).filter((r) => r.enabled && r.kind === 'cap' && (
    r.scopeType === 'all'
    || (r.scopeType === 'actor' && (r.scopeValue === '*' || r.scopeValue === tok.actor_id))
    || (r.scopeType === 'owner' && tok.owner_id !== null && (r.scopeValue === '*' || r.scopeValue === tok.owner_id))
    || (r.scopeType === 'namespace' && r.scopeValue === '*')))
}

function caps(tok: GatewayToken): string {
  const parts = [
    tok.daily_cap_usd !== null ? t('{amount} a day', { amount: money(tok.daily_cap_usd) }) : '',
    tok.monthly_cap_usd !== null ? t('{amount} a month', { amount: money(tok.monthly_cap_usd) }) : '',
    ...ruleCaps(tok).map((r) => limitText(r.metric, r.threshold, r.window)),
  ].filter(Boolean)
  return parts.length ? parts.join(', ') : t('No spending limit')
}

const columns = computed<GwColumn<Row>[]>(() => [
  { key: 'label', label: t('Access key'), phone: 'main', width: '24%' },
  { key: 'state', label: t('State'), phone: 'main', format: (r) => t(r.state) },
  { key: 'allowed_namespaces', label: t('Apps'), format: (r) => namespaceListText(r.allowed_namespaces) },
  { key: 'allowed_tiers', label: t('Model choices'), format: (r) => (r.allowed_tiers ? r.allowed_tiers.map(tierName).join(', ') : t('All model choices')) },
  { key: 'caps', label: t('Spending limit'), format: (r) => caps(r) },
  { key: 'expires_at', label: t('Expires'), format: (r) => (r.expires_at === null ? t('Never') : shortTime(r.expires_at)) },
])

// One sentence with the command name in the middle, split at the {command} mark so the name can be styled.
const gwNote = computed(() => {
  const [before = '', after = ''] = t('The {command} command signs in with a code you approve in the browser, then makes access keys and lists models for you.').split('{command}')
  return [before, after]
})

const creating = ref(false)
const open = ref<Row | null>(null)
const origin = typeof location === 'undefined' ? 'https://localhost:8787' : location.origin

function onNew() { creating.value = true }
function onNewClose() { creating.value = false }
function onCreated() { void tokens.reload() }
function onSelect(row: Row) { open.value = row }
function onDetailClose() { open.value = null }
function onRevoked() { void tokens.reload() }
function onRetry() { void tokens.reload() }
const ctx = computed(() => ({
  role: props.role, userId: props.userId,
  grantTiers: me.data.value?.grant?.allowedTiers ?? null, grantMaxHours: me.data.value?.grant?.maxTtlHours ?? null,
}))
const emptyText = computed(() => (isAdmin.value ? t('No access keys yet. Make one for a person or an agent with New access key.') : t('You have no access keys yet. Make your own with New access key.')))
const canMake = computed(() => isAdmin.value || me.data.value?.grant != null)
/** True when an access key that can still be used has no spending limit: the risk a runaway cost poses. */
const anyNoLimit = computed(() => rows.value.some((r) => r.state === 'Active' && caps(r) === t('No spending limit')))
</script>

<template>
  <section :aria-label="t('Access keys')">
    <div class="count-row">
      <p class="muted" role="status" aria-live="polite">
        <template v-if="tokens.loading.value && !tokens.data.value">{{ t('Loading the access keys.') }}</template>
        <template v-else>{{ t('{active} of {total} access keys active.', { active: activeCount, total: rows.length }) }}</template>
      </p>
      <GwButton variant="primary" :disabled="!canMake" @click="onNew">{{ t('New access key') }}</GwButton>
    </div>
    <p v-if="anyNoLimit" class="notice" role="status">
      {{ t('Some access keys have no spending limit, so they can spend without limit.') }}
      <RouterLink v-if="isAdmin" class="card-link" to="/alerts">{{ t('Set a spending limit') }}</RouterLink>
    </p>
    <p v-if="!isAdmin && me.data.value?.grant" class="panel grant-panel">
      <strong>{{ t('What your access keys may use.') }}</strong>
      {{ t('Your own access keys may use {namespaces}, {tiers}, and last up to {hours} hours.', { namespaces: namespaceListText(me.data.value.grant.allowedNamespaces), tiers: me.data.value.grant.allowedTiers ? t('the model choices {tiers}', { tiers: me.data.value.grant.allowedTiers.map(tierName).join(', ') }) : t('every model choice'), hours: me.data.value.grant.maxTtlHours }) }}
    </p>
    <p v-if="!isAdmin && !me.loading.value && !canMake" class="notice" role="status">
      {{ t('You cannot make an access key yet. Ask an admin to set which apps you may use.') }}
    </p>

    <GwTable
      :columns="columns" :rows="rows" :loading="tokens.loading.value && !tokens.data.value" :error="tokens.error.value" :caption="t('Gateway access keys')"
      selectable :empty-text="emptyText" :loading-rows="5" :phone-sub="(t: Row) => [who(t), namespaceListText(t.allowed_namespaces), caps(t)]" @select="onSelect" @retry="onRetry"
    >
      <template #cell-label="{ row }">
        <span class="stack-main">{{ row.label }}</span>
        <span class="stack-sub">{{ who(row) }}</span>
      </template>
      <template #cell-state="{ row }">
        <span class="pill" :class="{ pos: row.state === 'Active' }">{{ t(row.state) }}</span>
      </template>
      <template #cell-caps="{ row }">
        <span v-if="caps(row) === t('No spending limit')" class="pill warn">{{ caps(row) }}</span>
        <span v-else>{{ caps(row) }}</span>
      </template>
    </GwTable>

    <details class="cli-note">
      <summary>{{ t('For engineers: make keys from the terminal') }}</summary>
      <p class="muted">{{ gwNote[0] }}<span class="mono">gw</span>{{ gwNote[1] }}</p>
      <pre class="code-block" tabindex="0" :aria-label="t('Three gw commands')">gw login --url {{ origin }}
gw token --namespace 'billing.*' --ttl 8h
gw models</pre>
    </details>

    <TokenPanel
      :open="creating" :ctx="ctx" :users="users.data.value?.items ?? []" :known-namespaces="(namespaces.data.value?.items ?? []).map((n) => n.name)"
      :grant="me.data.value?.grant ?? null" @close="onNewClose" @created="onCreated"
    />
    <TokenDetail :token="open" :who="open ? who(open) : ''" :caps-text="open ? caps(open) : ''" @close="onDetailClose" @revoked="onRevoked" />
  </section>
</template>

<style scoped>
/* a closed disclosure reads as a quiet link, open ones give the code room to breathe */
.cli-note summary { cursor: pointer; color: var(--muted); }
.cli-note[open] summary { margin-bottom: 8px; }
</style>
