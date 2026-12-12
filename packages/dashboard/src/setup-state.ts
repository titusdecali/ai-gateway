import { t } from './i18n'
import { api, type CatalogModel, type GatewayState, type GatewayToken, type LogRow, type Namespace, type Page, type ProviderKey } from './api'

// The setup wizard's steps, worked out from the gateway's real state. Nothing about the wizard is
// stored in the browser: leave the page and come back, and the same steps show as done.

export type StepId = 'claim' | 'key' | 'models' | 'app'
export type StepStatus = 'done' | 'current' | 'locked'

export interface SetupStep { id: StepId; title: string; status: StepStatus; summary: string }

export interface SetupInput {
  state: GatewayState
  keys: ProviderKey[]
  models: CatalogModel[]
  namespaces: Namespace[]
  tokens: GatewayToken[]
  /** Calls that came back with an answer. */
  answeredCalls: LogRow[]
}

export interface SetupProgress { steps: SetupStep[]; current: StepId | null; done: number }

export const STEP_TITLES: Record<StepId, string> = {
  claim: 'Create your account',
  key: 'Add your AI provider key',
  models: 'Choose the models your team can use',
  app: 'Connect your first app',
}

const ORDER: StepId[] = ['claim', 'key', 'models', 'app']

/** Display names for the provider ids the gateway knows. An unknown id shows as itself. */
export const PROVIDER_NAMES: Record<string, string> = {
  openrouter: 'OpenRouter', openai: 'OpenAI', anthropic: 'Anthropic', google: 'Google', zenmux: 'ZenMux', fake: 'Fake provider (dev only)',
}
export const providerName = (id: string) => PROVIDER_NAMES[id] ?? id

/** Where each provider hands out API keys. A provider with no page here shows no link. */
export const KEY_PAGES: Record<string, string> = {
  openrouter: 'https://openrouter.ai/settings/keys',
  openai: 'https://platform.openai.com/api-keys',
  anthropic: 'https://console.anthropic.com/settings/keys',
  google: 'https://aistudio.google.com/apikey',
  zenmux: 'https://zenmux.ai/platform/pay-as-you-go',
}

// Only starts that belong to one provider. A plain "sk-" is used by OpenAI and others, so it picks nothing.
const KEY_PREFIXES: [prefix: string, provider: string][] = [['sk-or-', 'openrouter'], ['sk-ant-', 'anthropic']]

/** The provider a pasted key names by how it starts, or null when the start does not name one. */
export function providerFromKey(secret: string): string | null {
  const v = secret.trim()
  return KEY_PREFIXES.find(([prefix]) => v.startsWith(prefix))?.[1] ?? null
}

/** The label a new key gets when none is typed: "Anthropic key", then "Anthropic key 2", and so on. */
export function defaultKeyLabel(provider: string, keys: Pick<ProviderKey, 'provider' | 'label'>[]): string {
  const base = t('{provider} key', { provider: providerName(provider) })
  const taken = new Set(keys.filter((k) => k.provider === provider).map((k) => k.label))
  if (!taken.has(base)) return base
  let n = 2
  while (taken.has(`${base} ${n}`)) n++
  return `${base} ${n}`
}

const usableKey = (k: ProviderKey) => k.status === 'active' || k.status === 'draining'

function list(names: string[], max = 3): string {
  if (names.length <= max) return names.join(', ')
  return t('{names} and {n} more', { names: names.slice(0, max).join(', '), n: names.length - max })
}

export function keySummary(k: ProviderKey): string {
  const provider = providerName(k.provider)
  // A key still called by its default name needs the name only once.
  if (k.label === t('{provider} key', { provider })) return k.last4 ? t('{provider} key, ending in {last4}', { provider, last4: k.last4 }) : t('{provider} key', { provider })
  return k.last4 ? t('{provider} key "{label}", ending in {last4}', { provider, label: k.label, last4: k.last4 }) : t('{provider} key "{label}"', { provider, label: k.label })
}

/** Which steps are done, which one is next, and a one-line result for each done step. */
export function setupProgress(input: SetupInput): SetupProgress {
  const keys = input.keys.filter(usableKey)
  const active = input.models.filter((m) => m.status === 'active')
  const live = input.models.filter((m) => m.status !== 'retired')
  const done: Record<StepId, boolean> = {
    claim: !input.state.needsSetup,
    key: keys.length > 0,
    models: active.length > 0,
    // An app (namespace) and one answered call. The call proves the key, the models and the app all work.
    app: input.namespaces.length > 0 && input.answeredCalls.length > 0,
  }
  const user = input.state.user
  const lastCall = input.answeredCalls[0]
  const summaries: Record<StepId, string> = {
    claim: user ? t('Signed in as {name} ({email}).', { name: user.name, email: user.email }) : t('The first admin exists.'),
    key: keys.length === 0 ? '' : keys.length === 1 ? t('{key}.', { key: keySummary(keys[0]!) }) : t('{key}, and {n} more.', { key: keySummary(keys[0]!), n: keys.length - 1 }),
    models: t(live.length === 1 ? '{active} of {live} model allowed.' : '{active} of {live} models allowed.', { active: active.length, live: live.length }),
    app: lastCall ? t('{app} is connected. Its test message was answered by {model}.', { app: lastCall.namespace ?? list(input.namespaces.map((n) => n.name)), model: lastCall.model ?? t('a model') }) : '',
  }
  const current = ORDER.find((id) => !done[id]) ?? null
  return {
    current,
    done: ORDER.filter((id) => done[id]).length,
    steps: ORDER.map((id) => ({
      id, title: t(STEP_TITLES[id]),
      status: done[id] ? 'done' : id === current ? 'current' : 'locked',
      summary: done[id] ? summaries[id] : '',
    })),
  }
}

// A first-run gateway holds a handful of each; one page of 200 is plenty for the wizard.
const WIZARD_PAGE = 200
// The log filter allows at most 400 days. A test call older than that does not count.
const CALL_LOOKBACK_MS = 399 * 24 * 60 * 60 * 1000

/** Reads everything the wizard needs. Before the first admin exists, only the state can be read. */
export async function loadSetupInput(state: GatewayState, now = Date.now()): Promise<SetupInput> {
  const empty: SetupInput = { state, keys: [], models: [], namespaces: [], tokens: [], answeredCalls: [] }
  if (state.needsSetup || !state.signedIn || state.user?.role !== 'admin') return empty
  const [keys, models, namespaces, tokens, logs] = await Promise.all([
    api<Page<ProviderKey>>('/keys', { query: { limit: WIZARD_PAGE } }),
    api<{ models: CatalogModel[] }>('/models'),
    api<Page<Namespace>>('/namespaces', { query: { limit: WIZARD_PAGE } }),
    api<Page<GatewayToken>>('/tokens', { query: { limit: WIZARD_PAGE } }),
    api<{ rows: LogRow[] }>('/logs', { query: { status: 'ok', limit: 1, from: now - CALL_LOOKBACK_MS } }),
  ])
  return { state, keys: keys.items, models: models.models, namespaces: namespaces.items, tokens: tokens.items, answeredCalls: logs.rows }
}
