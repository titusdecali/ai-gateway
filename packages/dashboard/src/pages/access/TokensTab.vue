<script setup lang="ts">
import { t } from '../../i18n'
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { api, type GatewayToken, type Namespace, type Page, type Role, type User } from '../../api'
import GwButton from '../../components/GwButton.vue'
import GwTable, { type GwColumn } from '../../components/GwTable.vue'
import { count, money, shortDate } from '../../format'
import { tierName } from '../../models-logic'
import { amountText, limitText, type AlertRule } from '../../alert-text'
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

// The rule's own reading of the current window, added by the gateway. Null for a "*" (each one) rule.
type Rule = AlertRule & { current?: number | null }
/** One spending limit in the cell. A rule that watches exactly this key's scope also has a meter.
 * `scale` is the fill's share of the track, 0-1 — the meter animates it as a transform, not a width. */
interface CapEntry { text: string; meter?: { scale: number; over: boolean; text: string } }

// At this share of the limit the meter turns orange: close enough to act before calls stop.
const METER_WARN_PCT = 80
const METER_TEXT: Record<AlertRule['window'], string> = {
  hour: '{current} of {limit} this hour', day: '{current} of {limit} today', month: '{current} of {limit} this month',
}

/** "billing.*" and "billing" both start at billing. */
const patternBase = (p: string) => (p.endsWith('.*') ? p.slice(0, -2) : p)
/** An app rule on `app` covers every app this key may call: each of its apps is `app` or under it. */
function appRuleCovers(app: string, tok: GatewayToken): boolean {
  return tok.allowed_namespaces.length > 0 && tok.allowed_namespaces.every((p) => {
    if (p === '*') return false
    const base = patternBase(p)
    return base === app || base.startsWith(app + '.')
  })
}

/** Spending-limit rules from the Alerts page that cover every call this key makes, an app's own limit included. */
function ruleCaps(tok: GatewayToken): Rule[] {
  return ((rules.data.value?.rules ?? []) as Rule[]).filter((r) => r.enabled && r.kind === 'cap' && (
    r.scopeType === 'all'
    || (r.scopeType === 'actor' && (r.scopeValue === '*' || r.scopeValue === tok.actor_id))
    || (r.scopeType === 'owner' && tok.owner_id !== null && (r.scopeValue === '*' || r.scopeValue === tok.owner_id))
    || (r.scopeType === 'namespace' && (r.scopeValue === '*' || (r.scopeValue !== null && appRuleCovers(r.scopeValue, tok))))))
}

function ruleEntry(r: Rule): CapEntry {
  const app = r.scopeType === 'namespace' && r.scopeValue !== '*' ? r.scopeValue : null
  const withApp = (text: string) => (app ? t('{limit} (app {app})', { limit: text, app }) : text)
  const entry: CapEntry = { text: withApp(limitText(r.metric, r.threshold, r.window)) }
  if (typeof r.current === 'number' && r.threshold > 0) {
    const pct = (r.current / r.threshold) * 100
    const current = r.metric === 'spend' ? money(r.current) : count(r.current)
    entry.meter = { scale: Math.min(pct, 100) / 100, over: pct >= METER_WARN_PCT, text: withApp(t(METER_TEXT[r.window], { current, limit: amountText(r.metric, r.threshold) })) }
  }
  return entry
}

/** Every spending limit on this key: its own daily and monthly fields (older keys), then the Alerts rules. */
function capEntries(tok: GatewayToken): CapEntry[] {
  const own: CapEntry[] = [
    ...(tok.daily_cap_usd !== null ? [{ text: t('{amount} a day', { amount: money(tok.daily_cap_usd) }) }] : []),
    ...(tok.monthly_cap_usd !== null ? [{ text: t('{amount} a month', { amount: money(tok.monthly_cap_usd) }) }] : []),
  ]
  return [...own, ...ruleCaps(tok).map(ruleEntry)]
}

function caps(tok: GatewayToken): string {
  const parts = capEntries(tok).map((e) => e.text)
  return parts.length ? parts.join(', ') : t('No spending limit')
}

/** Only what differs from a key's default (every app, every model, no end), joined by " · ". Empty for a default key. */
function limitsText(r: Row): string {
  const parts: string[] = []
  if (!(r.allowed_namespaces.length === 1 && r.allowed_namespaces[0] === '*')) parts.push(t('Only {apps}', { apps: r.allowed_namespaces.join(', ') }))
  if (r.allowed_tiers) parts.push(t('{tiers} only', { tiers: r.allowed_tiers.map(tierName).join(', ') }))
  if (r.allowed_models) parts.push(t('Models {list}', { list: r.allowed_models.join(', ') }))
  if (r.expires_at !== null && r.state !== 'Expired') parts.push(t('Stops {date}', { date: shortDate(r.expires_at) }))
  return parts.join(' · ')
}

/** The Alerts form for a new spending limit on this key's caller. */
function limitLink(tok: GatewayToken) {
  return { path: '/alerts', query: { rule: 'new', kind: 'cap', actor: tok.actor_id } }
}
/** A link inside a clickable row: follow the link, do not also open the row's panel. */
function onLinkClick(e: Event) { e.stopPropagation() }

// The Limits column shows only when some key is narrowed; a column of empty cells is noise.
const anyLimits = computed(() => rows.value.some((r) => limitsText(r) !== ''))
const columns = computed<GwColumn<Row>[]>(() => [
  { key: 'label', label: t('Access key'), phone: 'main', width: '30%' },
  ...(anyLimits.value ? [{ key: 'limits', label: t('Limits'), format: (r: Row) => limitsText(r) } as GwColumn<Row>] : []),
  { key: 'caps', label: t('Spending limit'), phone: 'main', width: '32%', format: (r) => caps(r) },
])
/** The phone's second line: who holds the key, then only what is not the default (a state other than active, a limit). */
function phoneSub(r: Row): string[] {
  return [who(r), r.state === 'Active' ? '' : t(r.state), limitsText(r)].filter(Boolean)
}

// One sentence with the command name in the middle, split at the {command} mark so the name can be styled.
const gwNote = computed(() => {
  const [before = '', after = ''] = t('The {command} command signs in with a code you approve in the browser, then makes access keys and lists models for you.').split('{command}')
  return [before, after]
})

const creating = ref(false)
// Apps to fill in the new key's form: an app's panel links here with ?new=1&app=<name>.
const startApps = ref<string[]>([])
const open = ref<Row | null>(null)
const route = useRoute()
const router = useRouter()
onMounted(() => {
  if (route.query.new !== '1') return
  startApps.value = typeof route.query.app === 'string' && route.query.app ? [route.query.app] : []
  creating.value = true
  // The link did its job. A reload must not open the form again.
  void router.replace({ query: { tab: 'tokens' } })
})
const origin = typeof location === 'undefined' ? 'https://localhost:8787' : location.origin

function onNew() { startApps.value = []; creating.value = true }
function onNewClose() { creating.value = false }
function onCreated() { void tokens.reload() }
function onAppAdded() { void namespaces.reload() }
function onSelect(row: Row) { open.value = row }
function onDetailClose() { open.value = null }
function onRevoked() { void tokens.reload() }
function onRetry() { void tokens.reload() }
const ctx = computed(() => ({
  role: props.role, userId: props.userId,
  grantTiers: me.data.value?.grant?.allowedTiers ?? null, grantMaxHours: me.data.value?.grant?.maxTtlHours ?? null,
}))
const emptyText = computed(() => (isAdmin.value ? t('No access keys yet. Every app or person that calls the gateway holds an access key. Make one with New access key.') : t('You have no access keys yet. Make your own with New access key.')))
const knownNamespaces = computed(() => (namespaces.data.value?.items ?? []).map((n) => n.name))
const canMake = computed(() => isAdmin.value || me.data.value?.grant != null)
/** True when an access key that can still be used has no spending limit: the risk a runaway cost poses. */
const anyNoLimit = computed(() => rows.value.some((r) => r.state === 'Active' && capEntries(r).length === 0))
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
    <p v-if="anyNoLimit" class="callout no-limit" role="status">
      {{ t('Some access keys have no spending limit, so they can spend without limit.') }}
      <RouterLink v-if="isAdmin" class="card-link" :to="{ path: '/alerts', query: { rule: 'new', kind: 'cap' } }">{{ t('Set a spending limit') }}</RouterLink>
    </p>
    <p v-if="!isAdmin && me.data.value?.grant" class="panel grant-panel">
      <strong>{{ t('What your access keys may use.') }}</strong>
      {{ t('Your own access keys may use {namespaces}, {tiers}, and last up to {hours} hours.', { namespaces: namespaceListText(me.data.value.grant.allowedNamespaces), tiers: me.data.value.grant.allowedTiers ? t('the model choices {tiers}', { tiers: me.data.value.grant.allowedTiers.map(tierName).join(', ') }) : t('every model choice'), hours: me.data.value.grant.maxTtlHours }) }}
    </p>
    <p v-if="!isAdmin && !me.loading.value && !canMake" class="callout no-limit" role="status">
      {{ t('You cannot make an access key yet. Ask an admin to set which apps you may use.') }}
    </p>

    <GwTable
      :columns="columns" :rows="rows" :loading="tokens.loading.value && !tokens.data.value" :error="tokens.error.value" :caption="t('Gateway access keys')"
      selectable :empty-text="emptyText" :loading-rows="5" :phone-sub="phoneSub" @select="onSelect" @retry="onRetry"
    >
      <template #cell-label="{ row }">
        <span class="stack-main">{{ row.label }}</span>
        <span class="stack-sub">{{ who(row) }}</span>
      </template>
      <template #cell-limits="{ row }">
        <span v-if="row.state !== 'Active'" class="pill neg">{{ t(row.state) }}</span>
        <span v-if="limitsText(row)" :class="{ muted: row.state !== 'Active' }"> {{ limitsText(row) }}</span>
      </template>
      <template #cell-caps="{ row }">
        <template v-if="capEntries(row).length">
          <span v-for="(e, i) in capEntries(row)" :key="i" class="cap">
            <template v-if="e.meter">
              <span class="num">{{ e.meter.text }}</span>
              <span class="meter" :class="{ over: e.meter.over }" aria-hidden="true"><span :style="{ transform: `scaleX(${e.meter.scale})` }" /></span>
            </template>
            <span v-else>{{ e.text }}</span>
          </span>
        </template>
        <RouterLink v-else-if="isAdmin" class="muted no-limit-link" :to="limitLink(row)" @click="onLinkClick">{{ t('No spending limit') }}</RouterLink>
        <span v-else class="muted">{{ t('No spending limit') }}</span>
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
      :open="creating" :ctx="ctx" :start-apps="startApps" :users="users.data.value?.items ?? []" :known-namespaces="knownNamespaces"
      :grant="me.data.value?.grant ?? null" @close="onNewClose" @created="onCreated" @app-added="onAppAdded"
    />
    <TokenDetail :token="open" :who="open ? who(open) : ''" :caps-text="open ? caps(open) : ''" :no-limit="open ? capEntries(open).length === 0 : false" :can-set-limit="isAdmin" @close="onDetailClose" @revoked="onRevoked" />
  </section>
</template>

<style scoped>
/* a closed disclosure reads as a quiet link, open ones give the code room to breathe */
.cli-note summary { cursor: pointer; color: var(--muted); }
.cli-note[open] summary { margin-bottom: 8px; }
.no-limit { margin-bottom: 12px; }
.cap { display: grid; }
.cap + .cap { margin-top: 6px; }
/* The same meter as on Alerts: the text first, the meter under it. */
/* Quiet until pointed at: the banner above already says some keys have no limit. */
.no-limit-link { text-decoration: none; text-underline-offset: 3px; }
.no-limit-link:hover { text-decoration: underline; }
</style>
