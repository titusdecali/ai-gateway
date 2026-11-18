import { createRouter, createWebHistory, type RouteLocationNormalized, type RouteRecordRaw } from 'vue-router'
import { setUnauthorizedHandler, type Role } from './api'
import { currentState, refreshState } from './session'

// Pages. A page that should appear in the sidebar sets `meta.nav`; GwShell builds the sidebar from
// these, in this order, grouped by `group`. Later tasks add their pages here.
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
    // Only the path goes into the URL, never a code or a token.
    return to.fullPath === '/' || to.name === 'setup' ? '/signin' : { path: '/signin', query: { next: to.path } }
  }
  if (to.name === 'signin' || to.name === 'home') return homeFor(state.user.role)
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
    document.title = to.meta.title ? `${to.meta.title} · AI Gateway` : 'AI Gateway'
  })
  setUnauthorizedHandler(() => {
    void refreshState().finally(() => {
      if (router.currentRoute.value.name !== 'signin') void router.push({ path: '/signin', query: { next: router.currentRoute.value.path } })
    })
  })
  return router
}
