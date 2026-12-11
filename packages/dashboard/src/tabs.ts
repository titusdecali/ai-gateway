// The tabs of the Models and Access pages, and which role sees which.
import type { Role } from './api'

export interface TabDef { id: string; label: string; roles: Role[] }

const ADMIN: Role[] = ['admin']
const STAFF: Role[] = ['admin', 'engineer']

// Order matches what setup teaches first: apps, then the keys that call them, who may sign in, then
// the provider keys behind it all. An engineer's one tab (Access keys) is unaffected by this order.
const ACCESS_TABS: TabDef[] = [
  { id: 'namespaces', label: 'Apps', roles: ADMIN },
  { id: 'tokens', label: 'Access keys', roles: STAFF },
  { id: 'people', label: 'People', roles: ADMIN },
  { id: 'keys', label: 'Provider keys', roles: ADMIN },
]

// An engineer reads both tabs. Only an admin changes anything on them.
// There used to be a third "Updates" tab for the catalog sync job; it covered nothing a person
// visited on its own, so its status and controls now live on the Model list tab instead.
const MODELS_TABS: TabDef[] = [
  { id: 'tiers', label: 'Model choice', roles: STAFF },
  { id: 'catalog', label: 'Model list', roles: STAFF },
]

export const accessTabsFor = (role: Role): TabDef[] => ACCESS_TABS.filter((t) => t.roles.includes(role))
export const modelsTabsFor = (role: Role): TabDef[] => MODELS_TABS.filter((t) => t.roles.includes(role))

/** The tab to show: the asked one when this role may see it, else the first. */
export function pickTab(tabs: TabDef[], asked: unknown): string {
  const hit = typeof asked === 'string' ? tabs.find((t) => t.id === asked) : undefined
  return (hit ?? tabs[0])?.id ?? ''
}
