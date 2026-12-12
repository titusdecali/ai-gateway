<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { NavMeta } from '../router'
import { session, signOut } from '../session'
import { t } from '../i18n'
import { canAsk, openAsk, resetAsk } from '../ask'
import GwAsk from './GwAsk.vue'
import GwLangToggle from './GwLangToggle.vue'
import GwMark from './GwMark.vue'
import GwThemeToggle from './GwThemeToggle.vue'

// The frame of every screen.
//
// The face of this product: the doorway mark (a solid arch with an open door) beside the name
// "AI Gateway" and this gateway's host, at the top of the sidebar or the top bar. Every selection
// is marked by one thin accent line: the active nav item on its left edge, a tab under its label.
// Figures are set in the mono face so digits stack.
//
// Two layouts:
// - default: a 256px labelled sidebar on the panel surface with one hairline between it and the
//   canvas, no top bar, the canvas fluid with 32px padding. Nav comes from the
//   routes with `meta.nav` (router.ts). Under 861px the sidebar folds into a 48px top bar with the
//   screen's name and a menu button that opens the nav as a full-screen sheet.
// - plain: no sidebar. A 56px top bar over a centred column, for sign-in and the setup wizard,
//   where there is nowhere else to go yet.
//
// Grid arithmetic at 1440: 256 sidebar + 32 + 1120 content + 32 = 1440. Plain: the top bar and the
// content share one 1040px column, centred, 200px each side at 1440; 16px margins on a phone.
withDefaults(defineProps<{ plain?: boolean }>(), { plain: false })

const route = useRoute()
const router = useRouter()
const menuOpen = ref(false)
const signingOut = ref(false)

const host = typeof location === 'undefined' ? '' : location.host
const user = computed(() => session.state?.user ?? null)
const title = computed(() => (route.meta.title ? t(route.meta.title) : 'AI Gateway'))

interface NavItem { path: string; nav: NavMeta }
const groups = computed(() => {
  const role = user.value?.role
  const items: NavItem[] = router.getRoutes()
    .filter((r) => r.meta.nav && role && (!r.meta.nav.roles || r.meta.nav.roles.includes(role)))
    .map((r) => ({ path: r.path, nav: r.meta.nav! }))
  const out: { name: string; items: NavItem[] }[] = []
  for (const item of items) {
    const name = item.nav.group ?? ''
    const g = out.find((x) => x.name === name)
    if (g) g.items.push(item)
    else out.push({ name, items: [item] })
  }
  return out
})

watch(() => route.fullPath, () => { menuOpen.value = false })

function onMenuToggle() {
  menuOpen.value = !menuOpen.value
}

function onMenuClose() {
  menuOpen.value = false
}

/** Ask (GwAsk) is for viewers and admins. */
const showAsk = computed(() => user.value !== null && canAsk())

function onAsk() {
  menuOpen.value = false
  openAsk()
}

async function onSignOut() {
  signingOut.value = true
  try {
    await signOut()
    resetAsk()
    await router.push('/signin')
  } finally {
    signingOut.value = false
  }
}

/** A speech bubble with a question mark, 16px outline like the nav icons. */
const ASK_ICON = 'M2.5 4.5a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H7l-3 2.5V11.5h.5a2 2 0 0 1-2-2zM6.6 5.6a1.4 1.4 0 1 1 1.9 1.3c-.3.1-.5.4-.5.7v.3M8 9.6v.1'

const initial = computed(() => (user.value?.name.trim()[0] ?? '?').toUpperCase())
</script>

<template>
  <div v-if="plain" class="plain">
    <header class="topbar">
      <div class="brand">
        <GwMark />
        <span class="name">AI Gateway</span>
        <span class="host">{{ host }}</span>
      </div>
      <div class="who">
        <template v-if="user">
          <span class="person">{{ user.name }}</span>
          <button type="button" class="btn ghost" :disabled="signingOut" @click="onSignOut">{{ t('Sign out') }}</button>
        </template>
        <GwLangToggle />
        <GwThemeToggle />
      </div>
    </header>
    <main class="column">
      <slot />
    </main>
  </div>

  <div v-else class="app">
    <div class="phone-bar">
      <GwMark />
      <span class="phone-title">{{ title }}</span>
      <GwLangToggle />
      <GwThemeToggle />
      <button v-if="showAsk" type="button" class="btn ghost ask-icon" data-ask-open :aria-label="t('Ask')" @click="onAsk">
        <svg viewBox="0 0 16 16" aria-hidden="true"><path :d="ASK_ICON" /></svg>
      </button>
      <button type="button" class="btn ghost menu-toggle" aria-controls="gw-nav" :aria-expanded="menuOpen" @click="onMenuToggle">{{ t('Menu') }}</button>
    </div>
    <aside id="gw-nav" class="sidebar" :class="{ open: menuOpen }">
      <div class="brand">
        <GwMark />
        <div class="brand-text">
          <span class="name">AI Gateway</span>
          <span class="host">{{ host }}</span>
        </div>
        <button type="button" class="btn ghost sheet-close" :aria-label="t('Close the menu')" @click="onMenuClose">
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>
        </button>
      </div>
      <nav :aria-label="t('Main')">
        <div v-for="g in groups" :key="g.name" class="group">
          <p v-if="g.name" class="group-label">{{ t(g.name) }}</p>
          <RouterLink v-for="item in g.items" :key="item.path" :to="item.path" class="nav-item">
            <svg viewBox="0 0 16 16" aria-hidden="true"><path :d="item.nav.icon" /></svg>
            <span>{{ t(item.nav.label) }}</span>
          </RouterLink>
        </div>
      </nav>
      <button v-if="showAsk" type="button" class="btn ghost bottom ask-button" data-ask-open aria-keyshortcuts="/" @click="onAsk">
        <svg viewBox="0 0 16 16" aria-hidden="true"><path :d="ASK_ICON" /></svg>
        <span>{{ t('Ask') }}</span>
        <kbd aria-hidden="true">/</kbd>
      </button>
      <div v-if="user" class="user-row" :class="{ bottom: !showAsk }">
        <span class="avatar" aria-hidden="true">{{ initial }}</span>
        <span class="user-text">
          <span class="person">{{ user.name }}</span>
          <span class="role">{{ t(user.role) }}</span>
        </span>
        <button type="button" class="btn ghost" :disabled="signingOut" @click="onSignOut">{{ t('Sign out') }}</button>
      </div>
    </aside>
    <main class="canvas">
      <div class="in-canvas"><GwLangToggle /><GwThemeToggle /></div>
      <slot />
    </main>
    <GwAsk v-if="showAsk" />
  </div>
</template>

<style scoped>
.brand { display: flex; align-items: center; gap: 10px; min-width: 0; }
.name { font-weight: 600; white-space: nowrap; }
.host { color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.person { font-weight: 500; }

/* plain */
.topbar { display: flex; align-items: center; justify-content: space-between; gap: 16px; width: min(1040px, 100% - 64px); height: 56px; margin: 0 auto; }
.topbar .brand .host::before { content: "·"; margin-right: 10px; color: var(--muted); }
.who { display: flex; align-items: center; gap: 8px; min-width: 0; }
.column { width: min(1040px, 100% - 64px); margin: 0 auto; padding: 24px 0 64px; }

/* full */
.sidebar { padding: 20px 12px 16px; }
.sidebar .brand { padding: 0 8px 20px; }
.brand-text { display: grid; min-width: 0; line-height: 18px; }
.brand-text .host { font-size: var(--fs-small); }
.nav-item { margin: 1px 0; }
.nav-item.router-link-active { background: var(--active); color: var(--text); box-shadow: inset 2px 0 0 var(--accent); }
.nav-item svg { fill: none; stroke: currentColor; stroke-linecap: round; stroke-linejoin: round; }
.group + .group { margin-top: 24px; }
.group-label { margin: 0 8px 8px; font-size: var(--fs-small); color: var(--muted); }
.user-row { display: flex; align-items: center; gap: 10px; padding: 8px; }
.avatar { display: grid; place-items: center; width: 28px; height: 28px; flex: none; border-radius: 50%; background: var(--raised); font-size: var(--fs-small); font-weight: 600; }
.user-text { display: grid; flex: 1; min-width: 0; line-height: 18px; }
.user-text .person { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.role { color: var(--muted); font-size: var(--fs-small); text-transform: capitalize; }
.user-row .btn { height: 32px; padding: 0 8px; }
/* The theme button sits in the top right corner of the canvas, in the 32px of padding above the
   page's own title row, so it never meets a page's action button or a long name in the sidebar. */
.canvas { position: relative; }
.in-canvas { position: absolute; top: 4px; right: var(--pad); display: flex; align-items: center; gap: 4px; }
.in-canvas :deep(.theme-toggle) { width: 28px; height: 28px; }
.ask-button { justify-content: flex-start; gap: 10px; width: 100%; height: 36px; margin-bottom: 4px; padding: 0 8px; color: var(--muted); }
.ask-button:hover { color: var(--text); }
.ask-button span { flex: 1; text-align: left; }
.ask-button svg, .ask-icon svg { width: 16px; height: 16px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
.ask-button kbd { min-width: 20px; height: 20px; padding: 0 5px; border: 1px solid var(--border); border-radius: 4px; color: var(--faint); font: 500 11px/18px var(--font-mono); text-align: center; }
.ask-icon { width: 44px; height: 44px; padding: 0; flex: none; }
.phone-bar, .sheet-close, .ask-icon { display: none; }

@media (max-width: 860px) {
  /* the sidebar is a fixed sheet here, so the grid holds the bar and the canvas: keep both at the top */
  .app { grid-template-rows: auto 1fr; align-content: start; }
  .phone-bar { position: sticky; top: 0; z-index: 10; display: flex; align-items: center; gap: 10px; height: 48px; padding: 0 8px 0 16px; background: var(--ground); }
  .phone-title { flex: 1; font-weight: 600; }
  /* the phone bar has its own theme button */
  .in-canvas { display: none; }
  .sheet-close { display: inline-flex; width: 36px; padding: 0; margin-left: auto; }
  .ask-icon { display: inline-flex; align-items: center; justify-content: center; }
  /* the phone bar has its own Ask button; the menu sheet does not repeat it */
  .ask-button { display: none; }
  .sidebar .user-row { margin-top: auto; }
  .sheet-close svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; }
  .sidebar { padding: 8px 16px 16px; }
  .sidebar .brand { height: 48px; padding: 0; margin-bottom: 8px; }
  .nav-item { height: 44px; }
}
@media (max-width: 640px) {
  .topbar { width: calc(100% - 32px); }
  .topbar .host { display: none; }
  /* The name stays so the person can see who is signed in. It is cut short if needed. */
  /* The product name never shrinks. The person's name takes what is left and is cut short. */
  .topbar .brand { flex: none; }
  .topbar { gap: 12px; }
  .who { flex: 1 1 auto; justify-content: flex-end; gap: 4px; }
  .who .person { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .who .btn { flex: none; }
  .column { width: calc(100% - 32px); padding-top: 16px; }
}
</style>
