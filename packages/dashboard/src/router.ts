import { t } from './i18n'
import { createRouter, createWebHistory, type RouteLocationNormalized, type RouteRecordRaw } from 'vue-router'
import { setUnauthorizedHandler, type Role } from './api'
import { currentState, refreshState } from './session'

// Pages. A page that should appear in the sidebar sets `meta.nav`; GwShell builds the sidebar from
// these, in this order, grouped by `group`.
//
// meta.nav: { label, icon (an SVG path for a 16px outline icon), group?, roles? (default: every role) }
// meta.title: the page name, for the browser tab and the phone's top bar.

export interface NavMeta { label: string; icon: string; group?: string; roles?: Role[] }

declare module 'vue-router' {
  interface RouteMeta { title?: string; nav?: NavMeta; public?: boolean }
}

export const routes: RouteRecordRaw[] = [
  { path: '/signin', name: 'signin', component: () => import('./pages/SignIn.vue'), meta: { title: 'Sign in', public: true } },
  { path: '/setup', name: 'setup', component: () => import('./pages/Setup.vue'), meta: { title: 'Set up', public: true } },
  // Overview and calls. First in the list, so an admin or a viewer lands on the overview.
  // Grouped in the sidebar: "Watch" for the daily screens, "Set up" for the ones a person visits rarely.
  { path: '/overview', name: 'overview', component: () => import('./pages/Overview.vue'), meta: { title: 'Overview', nav: { label: 'Overview', icon: 'M3 13.5h10M4.5 11V8M8 11V3.5M11.5 11V6', group: 'Watch', roles: ['admin', 'viewer'] } } },
  // The path stays /logs (bookmarks and alert email links keep working); only the name on screen changed to "Calls".
  { path: '/logs', name: 'logs', component: () => import('./pages/Logs.vue'), meta: { title: 'Calls', nav: { label: 'Calls', icon: 'M3 4h10M3 8h10M3 12h6', group: 'Watch', roles: ['admin', 'viewer'] } } },
  // The page `gw login` opens. Signed in, any role; not in the sidebar.
  { path: '/cli', name: 'cli', component: () => import('./pages/CliApprove.vue'), meta: { title: 'Approve a terminal sign-in' } },
  // Models and access. An engineer sees both pages and can change nothing on Models. Only Tokens is theirs on Access.
  { path: '/models', name: 'models', component: () => import('./pages/Models.vue'), meta: { title: 'Models', nav: { label: 'Models', icon: 'M8 1.8l5.2 3v6.4L8 14.2l-5.2-3V4.8zM8 8L2.9 4.9M8 8l5.1-3.1M8 8v6.1', group: 'Set up', roles: ['admin', 'engineer'] } } },
  { path: '/access', name: 'access', component: () => import('./pages/Access.vue'), meta: { title: 'Access', nav: { label: 'Access', icon: 'M10.5 6a2.5 2.5 0 1 1-2.2-2.5A2.5 2.5 0 0 1 10.5 6zM2.5 13.5c.4-2.2 2.2-3.5 4.7-3.5h1.1c2.5 0 4.3 1.3 4.7 3.5M13 4.5v3M14.5 6h-3', group: 'Set up', roles: ['admin', 'engineer'] } } },
  // Alerts, rules, settings. Settings shows only an admin's controls (the theme is the menu in the frame), so
  // only an admin gets it in the sidebar.
  { path: '/alerts', name: 'alerts', component: () => import('./pages/Alerts.vue'), meta: { title: 'Alerts and limits', nav: { label: 'Alerts and limits', icon: 'M8 2.5A3.5 3.5 0 0 0 4.5 6v2.5L3 11h10l-1.5-2.5V6A3.5 3.5 0 0 0 8 2.5zM6.5 13a1.5 1.5 0 0 0 3 0', group: 'Watch', roles: ['admin', 'viewer', 'engineer'] } } },
  { path: '/rules', name: 'rules', component: () => import('./pages/Rules.vue'), meta: { title: 'Rules', nav: { label: 'Rules', icon: 'M8 2l5 2v4c0 3-2.2 5.2-5 6-2.8-.8-5-3-5-6V4z', group: 'Set up', roles: ['admin'] } } },
  { path: '/settings', name: 'settings', component: () => import('./pages/Settings.vue'), meta: { title: 'Settings', nav: { label: 'Settings', icon: 'M3 4h6M12 4h1M3 8h1M7 8h6M3 12h7M10.5 2.5v3M5.5 6.5v3M11.5 10.5v3', group: 'Set up', roles: ['admin'] } } },
  { path: '/', name: 'home', component: { render: () => null } },
  { path: '/:rest(.*)*', redirect: '/' },
]

/** Where a signed-in person lands: the first sidebar page their role can see, or the setup wizard. */
export function homeFor(role: Role, all: readonly RouteRecordRaw[] = routes): string {
  const page = all.find((r) => r.meta?.nav && (!r.meta.nav.roles || r.meta.nav.roles.includes(role)))
  return page?.path ?? '/setup'
}

/** The redirect for a navigation, from the gateway's state. Null lets it through. */
export async function guard(to: RouteLocationNormalized): Promise<string | { path: string; query?: Record<string, string> } | null> {
  const state = await currentState()
  if (state.needsSetup) return to.name === 'setup' ? null : '/setup'
  if (!state.signedIn || !state.user) {
    if (to.name === 'signin') return null
    // The path and its query go into the URL, so an alert email's Logs link still opens its view after
    // sign-in. Page queries hold filters only, never a code or a token.
    return to.fullPath === '/' || to.name === 'setup' ? '/signin' : { path: '/signin', query: { next: to.fullPath } }
  }
  if (to.name === 'signin' || to.name === 'home') return homeFor(state.user.role)
  // Setup is for admins. Anyone else who opens it, from an old bookmark say, goes to their own start page.
  if (to.name === 'setup' && state.user.role !== 'admin') return homeFor(state.user.role)
  return null
}

export function createAppRouter() {
  const router = createRouter({ history: createWebHistory('/admin/'), routes })
  router.beforeEach(async (to) => {
    try {
      return (await guard(to)) ?? true
    } catch {
      // The gateway did not answer. Show the sign-in screen, which says so and offers a retry.
      return to.name === 'signin' ? true : '/signin'
    }
  })
  router.afterEach((to) => {
    document.title = to.meta.title ? `${t(to.meta.title)} · AI Gateway` : 'AI Gateway'
  })
  setUnauthorizedHandler(() => {
    void refreshState().finally(() => {
      if (router.currentRoute.value.name !== 'signin') void router.push({ path: '/signin', query: { next: router.currentRoute.value.path } })
    })
  })
  return router
}
