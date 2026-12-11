import type { Deps } from '../pipeline'
import type { AdminApp } from './app'
import { accessRoutes } from './routes-access'
import { cliRoutes } from './routes-cli'
import { configRoutes } from './routes-config'
import { reportRoutes } from './routes-reports'
import { siteRoutes } from './routes-site'

/** Admin routes that are always mounted. Each task adds one line. */
export const defaultAdminRoutes = (deps: Deps): ((app: AdminApp) => void)[] => [
  reportRoutes(deps),
  accessRoutes(deps),
  configRoutes(deps),
  cliRoutes(deps),
  siteRoutes(deps),
]
