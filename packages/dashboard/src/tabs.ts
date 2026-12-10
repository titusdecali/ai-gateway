// The tabs of the Models and Access pages, and which role sees which.
import type { Role } from './api'

export interface TabDef { id: string; label: string; roles: Role[] }

const ADMIN: Role[] = ['admin']
const STAFF: Role[] = ['admin', 'engineer']

const ACCESS_TABS: TabDef[] = [
  { id: 'tokens', label: 'Access keys', roles: STAFF },
  { id: 'keys', label: 'Provider keys', roles: ADMIN },
  { id: 'namespaces', label: 'Apps', roles: ADMIN },
  { id: 'people', label: 'People', roles: ADMIN },
]

// An engineer reads all three tabs. Only an admin changes anything on them.
const MODELS_TABS: TabDef[] = [
  { id: 'tiers', label: 'Model choice', roles: STAFF },
  { id: 'catalog', label: 'Model list', roles: STAFF },
  { id: 'sync', label: 'Updates', roles: STAFF },
]

export const accessTabsFor = (role: Role): TabDef[] => ACCESS_TABS.filter((t) => t.roles.includes(role))
export const modelsTabsFor = (role: Role): TabDef[] => MODELS_TABS.filter((t) => t.roles.includes(role))

/** The tab to show: the asked one when this role may see it, else the first. */
export function pickTab(tabs: TabDef[], asked: unknown): string {
  const hit = typeof asked === 'string' ? tabs.find((t) => t.id === asked) : undefined
  return (hit ?? tabs[0])?.id ?? ''
}
