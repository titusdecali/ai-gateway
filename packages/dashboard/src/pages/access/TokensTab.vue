<script setup lang="ts">
import { t } from '../../i18n'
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

function who(tok: GatewayToken): string {
  if (tok.actor_type === 'human') return tok.actor_id === props.userId ? t('You') : nameOf.value.get(tok.actor_id) ?? t('A person')
  const owner = tok.owner_id === props.userId ? t('you') : nameOf.value.get(tok.owner_id ?? '') ?? t('an owner')
  return t('{agent}, owned by {owner}', { agent: tok.actor_id, owner })
}

function caps(tok: GatewayToken): string {
  const parts = [tok.daily_cap_usd !== null ? t('{amount} a day', { amount: money(tok.daily_cap_usd) }) : '', tok.monthly_cap_usd !== null ? t('{amount} a month', { amount: money(tok.monthly_cap_usd) }) : ''].filter(Boolean)
  return parts.length ? parts.join(', ') : t('No cap')
}

const columns = computed<GwColumn<Row>[]>(() => [
  { key: 'label', label: t('Token'), phone: 'main', width: '24%' },
  { key: 'state', label: t('State'), phone: 'main', format: (r) => t(r.state) },
  { key: 'allowed_namespaces', label: t('Namespaces'), format: (r) => r.allowed_namespaces.join(', ') },
  { key: 'allowed_tiers', label: t('Tiers'), format: (r) => (r.allowed_tiers ? r.allowed_tiers.join(', ') : t('All tiers')) },
  { key: 'caps', label: t('Cap'), format: (r) => caps(r) },
  { key: 'expires_at', label: t('Expires'), format: (r) => (r.expires_at === null ? t('Never') : shortTime(r.expires_at)) },
])

// One sentence with the command name in the middle, split at the {command} mark so the name can be styled.
const gwNote = computed(() => {
  const [before = '', after = ''] = t('The {command} command signs in with a code you approve in the browser, then makes tokens and lists models for you.').split('{command}')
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
const emptyText = computed(() => (isAdmin.value ? t('No tokens yet. Make one for a person or an agent with New token.') : t('You have no tokens yet. Make your own with New token.')))
const canMake = computed(() => isAdmin.value || me.data.value?.grant != null)
</script>

<template>
  <section :aria-label="t('Tokens')">
    <div class="count-row">
      <p class="muted" role="status" aria-live="polite">
        <template v-if="tokens.loading.value && !tokens.data.value">{{ t('Loading the tokens.') }}</template>
        <template v-else>{{ t('{active} active of {total}.', { active: activeCount, total: rows.length }) }}</template>
      </p>
      <GwButton variant="primary" :disabled="!canMake" @click="onNew">{{ t('New token') }}</GwButton>
    </div>
    <p v-if="!isAdmin && me.data.value?.grant" class="panel grant-panel">
      <strong>{{ t('Your grant.') }}</strong>
      {{ t('Your own tokens may use {namespaces}, {tiers}, and last up to {hours} hours.', { namespaces: me.data.value.grant.allowedNamespaces.join(', '), tiers: me.data.value.grant.allowedTiers ? t('the tiers {tiers}', { tiers: me.data.value.grant.allowedTiers.join(', ') }) : t('every tier'), hours: me.data.value.grant.maxTtlHours }) }}
    </p>
    <p v-if="!isAdmin && !me.loading.value && !canMake" class="notice" role="status">
      {{ t('You have no token grant yet, so you cannot make a token. Ask an admin to set which namespaces you may use.') }}
    </p>

    <GwTable
      :columns="columns" :rows="rows" :loading="tokens.loading.value && !tokens.data.value" :error="tokens.error.value" :caption="t('Gateway tokens')"
      selectable :empty-text="emptyText" :loading-rows="5" :phone-sub="(t: Row) => [who(t), t.allowed_namespaces.join(', ')]" @select="onSelect" @retry="onRetry"
    >
      <template #cell-label="{ row }">
        <span class="stack-main">{{ row.label }}</span>
        <span class="stack-sub">{{ who(row) }}</span>
      </template>
      <template #cell-state="{ row }">
        <span class="pill" :class="{ pos: row.state === 'Active' }">{{ t(row.state) }}</span>
      </template>
      <template #cell-caps="{ row }"><span :class="{ dash: caps(row) === t('No cap') }">{{ caps(row) }}</span></template>
    </GwTable>

    <div class="cli-note">
      <h2>{{ t('Prefer the terminal?') }}</h2>
      <p class="muted">{{ gwNote[0] }}<span class="mono">gw</span>{{ gwNote[1] }}</p>
      <pre class="code-block" tabindex="0" :aria-label="t('Three gw commands')">gw login --url {{ origin }}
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
