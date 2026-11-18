<script setup lang="ts">
import { computed, ref } from 'vue'
import { api, type GatewayToken, type Namespace, type Page, type Role, type User } from '../../api'
import GwButton from '../../components/GwButton.vue'
import GwTable, { type GwColumn } from '../../components/GwTable.vue'
import { DASH, money, shortTime } from '../../format'
import { useLoad } from '../../use-load'
import TokenDetail from './TokenDetail.vue'
import TokenPanel from './TokenPanel.vue'

// Tokens: every token the person may see. An admin sees all of them. An engineer sees their own and
// the agent tokens they own. "New token" opens the form in a side panel, and the new token shows
// once, there, with a curl line that works.
const props = defineProps<{ role: Role; userId: string }>()

interface Grant { allowedNamespaces: string[]; allowedTiers: string[] | null; maxTtlHours: number }

const isAdmin = computed(() => props.role === 'admin')
const tokens = useLoad(() => api<Page<GatewayToken>>('/tokens', { query: { limit: 200 } }))
const users = useLoad(() => (isAdmin.value ? api<Page<User>>('/users', { query: { limit: 200 } }) : Promise.resolve({ items: [], nextCursor: null } as Page<User>)))
const namespaces = useLoad(() => (isAdmin.value ? api<Page<Namespace>>('/namespaces', { query: { limit: 200 } }) : Promise.resolve({ items: [], nextCursor: null } as Page<Namespace>)))
const me = useLoad(() => (isAdmin.value ? Promise.resolve(null) : api<{ grant: Grant | null }>('/me')))

const nameOf = computed(() => new Map((users.data.value?.items ?? []).map((u) => [u.id, u.name])))
const now = Date.now()

type Row = GatewayToken & { state: 'Active' | 'Revoked' | 'Expired' }
const rows = computed<Row[]>(() => (tokens.data.value?.items ?? []).map((t) => ({
  ...t, state: t.revoked_at !== null ? 'Revoked' : t.expires_at !== null && t.expires_at < now ? 'Expired' : 'Active',
})))
const activeCount = computed(() => rows.value.filter((r) => r.state === 'Active').length)

function who(t: GatewayToken): string {
  if (t.actor_type === 'human') return t.actor_id === props.userId ? 'You' : nameOf.value.get(t.actor_id) ?? 'A person'
  const owner = t.owner_id === props.userId ? 'you' : nameOf.value.get(t.owner_id ?? '') ?? 'an owner'
  return `${t.actor_id}, owned by ${owner}`
}

function caps(t: GatewayToken): string {
  const parts = [t.daily_cap_usd !== null ? `${money(t.daily_cap_usd)} a day` : '', t.monthly_cap_usd !== null ? `${money(t.monthly_cap_usd)} a month` : ''].filter(Boolean)
  return parts.length ? parts.join(', ') : 'No cap'
}

const columns: GwColumn<Row>[] = [
  { key: 'label', label: 'Token', phone: 'main', width: '24%' },
  { key: 'state', label: 'State', phone: 'main' },
  { key: 'allowed_namespaces', label: 'Namespaces', format: (t) => t.allowed_namespaces.join(', ') },
  { key: 'allowed_tiers', label: 'Tiers', format: (t) => (t.allowed_tiers ? t.allowed_tiers.join(', ') : 'All tiers') },
  { key: 'caps', label: 'Cap', format: (t) => caps(t) },
  { key: 'expires_at', label: 'Expires', format: (t) => (t.expires_at === null ? 'Never' : shortTime(t.expires_at)) },
]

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
const emptyText = computed(() => (isAdmin.value ? 'No tokens yet. Make one for a person or an agent with New token.' : 'You have no tokens yet. Make your own with New token.'))
const canMake = computed(() => isAdmin.value || me.data.value?.grant != null)
</script>

<template>
  <section aria-label="Tokens">
    <div class="count-row">
      <p class="muted" role="status" aria-live="polite">
        <template v-if="tokens.loading.value && !tokens.data.value">Loading the tokens.</template>
        <template v-else>{{ activeCount }} active of {{ rows.length }}.</template>
      </p>
      <GwButton variant="primary" :disabled="!canMake" @click="onNew">New token</GwButton>
    </div>
    <p v-if="!isAdmin && me.data.value?.grant" class="panel grant-panel">
      <strong>Your grant.</strong>
      Your own tokens may use {{ me.data.value.grant.allowedNamespaces.join(', ') }}, {{ me.data.value.grant.allowedTiers ? 'the tiers ' + me.data.value.grant.allowedTiers.join(', ') : 'every tier' }}, and last up to {{ me.data.value.grant.maxTtlHours }} hours.
    </p>
    <p v-if="!isAdmin && !me.loading.value && !canMake" class="notice" role="status">
      You have no token grant yet, so you cannot make a token. Ask an admin to set which namespaces you may use.
    </p>

    <GwTable
      :columns="columns" :rows="rows" :loading="tokens.loading.value && !tokens.data.value" :error="tokens.error.value" caption="Gateway tokens"
      selectable :empty-text="emptyText" :loading-rows="5" :phone-sub="(t: Row) => [who(t), t.allowed_namespaces.join(', ')]" @select="onSelect" @retry="onRetry"
    >
      <template #cell-label="{ row }">
        <span class="stack-main">{{ row.label }}</span>
        <span class="stack-sub">{{ who(row) }}</span>
      </template>
      <template #cell-state="{ row }">
        <span class="pill" :class="{ pos: row.state === 'Active' }">{{ row.state }}</span>
      </template>
      <template #cell-caps="{ row }"><span :class="{ dash: caps(row) === 'No cap' }">{{ caps(row) }}</span></template>
    </GwTable>

    <div class="cli-note">
      <h2>Prefer the terminal?</h2>
      <p class="muted">The <span class="mono">gw</span> command signs in with a code you approve in the browser, then makes tokens and lists models for you.</p>
      <pre class="code-block" tabindex="0" aria-label="Three gw commands">gw login --url {{ origin }}
gw token --namespace 'billing.*' --ttl 8h
gw models</pre>
    </div>

    <TokenPanel
      :open="creating" :ctx="ctx" :users="users.data.value?.items ?? []" :known-namespaces="(namespaces.data.value?.items ?? []).map((n) => n.name)"
      :grant="me.data.value?.grant ?? null" @close="onNewClose" @created="onCreated"
    />
    <TokenDetail :token="open" :who="open ? who(open) : ''" @close="onDetailClose" @revoked="onRevoked" />
  </section>
</template>
