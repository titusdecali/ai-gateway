<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { NavMeta } from '../router'
import { session, signOut } from '../session'
import { t } from '../i18n'
import { canAsk, openAsk, resetAsk } from '../ask'
import { clearStatus, clockTime, statusState } from '../status'
import GwAsk from './GwAsk.vue'
import GwLangToggle from './GwLangToggle.vue'
import GwMark from './GwMark.vue'
import GwThemeToggle from './GwThemeToggle.vue'

// The frame of every screen: STRATIC · BENCH's relationship of a faint grid margin (the page's own
// body, see app.css) around an opaque, bordered sheet with four small corner ticks. Inside it: the
// open-plane sidebar (no tint against the canvas, split only by one hairline), the page's own
// content, and the status strip, a persistent band at the foot of the frame carrying the live
// state in one line (src/status.ts; a page adds up to 3 short facts of its own after the default
// ones, cleared here on every navigation so a fact never survives onto a page that did not set it).
//
// Two layouts:
// - default: a 240px sidebar with the nav grouped under "Watch" / "Set up" (router.ts meta.nav),
//   the gate mark and host at its head, the language and theme toggles, Ask and the signed-in
//   person at its foot — in the flow, never floating over a page's own action row (it used to be an
//   absolute-positioned corner overlay; it covered "Generate report" and the like). Under 861px the
//   sidebar folds into a 48px top bar with the page's name and a menu button that opens the nav as
//   a full-height sheet; the top bar carries its own EN/KO + theme + Ask, so the sheet drops those.
// - plain: no sidebar, no status strip. A centred column for sign-in and the setup wizard, where
//   there is nowhere else to go yet.
//
// The page's own content gets its padding from here too (.page-body): a page needs no padding of
// its own. The frame fills at least the viewport height even on a short page (Alerts, Access), so
// the status strip always lands at the true foot of the frame, never floating mid-page.
//
// At 480px and under, the frame and its corner ticks are dropped: the shell runs full-bleed, per
// the direction's own rule that a grid margin at phone width is a wasted strip of width, not a frame.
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

// A fact set by the page that was just left belongs to that page, not to whatever opens next.
watch(() => route.fullPath, () => { menuOpen.value = false; clearStatus() })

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
const MENU_ICON = 'M2 4.5h12M2 8h12M2 11.5h12'
const CLOSE_ICON = 'M4 4l8 8M12 4l-8 8'
</script>

<template>
  <div v-if="plain" class="shell-frame plain-frame">
    <span class="tick-tl" aria-hidden="true" /><span class="tick-tr" aria-hidden="true" />
    <span class="tick-bl" aria-hidden="true" /><span class="tick-br" aria-hidden="true" />
    <header class="topbar">
      <div class="brand">
        <GwMark />
        <span class="name">AI Gateway</span>
        <span class="host">{{ host }}</span>
      </div>
      <div class="who">
        <template v-if="user">
          <span class="person">{{ user.name }}</span>
          <button type="button" class="btn btn-ghost" :disabled="signingOut" @click="onSignOut">{{ t('Sign out') }}</button>
        </template>
        <GwLangToggle />
        <GwThemeToggle />
      </div>
    </header>
    <main class="column">
      <slot />
    </main>
  </div>

  <div v-else class="shell-frame">
    <span class="tick-tl" aria-hidden="true" /><span class="tick-tr" aria-hidden="true" />
    <span class="tick-bl" aria-hidden="true" /><span class="tick-br" aria-hidden="true" />

    <div class="topbar-phone">
      <div class="left">
        <GwMark />
        <span class="phone-title">{{ title }}</span>
      </div>
      <div class="phone-actions">
        <GwLangToggle />
        <GwThemeToggle />
        <button v-if="showAsk" type="button" class="btn btn-ghost ask-icon" data-ask-open :aria-label="t('Ask')" @click="onAsk">
          <svg viewBox="0 0 16 16" aria-hidden="true"><path :d="ASK_ICON" /></svg>
        </button>
        <button type="button" class="btn btn-ghost menu-toggle" aria-controls="gw-nav" :aria-expanded="menuOpen" :aria-label="t('Menu')" @click="onMenuToggle">
          <svg viewBox="0 0 16 16" aria-hidden="true"><path :d="MENU_ICON" /></svg>
        </button>
      </div>
    </div>

    <div class="shell">
      <aside id="gw-nav" class="sidebar" :class="{ open: menuOpen }">
        <div class="sidebar-brand">
          <span class="mark"><GwMark /></span>
          <div class="brand-text">
            <span class="name">AI Gateway</span>
            <span class="host">{{ host }}</span>
          </div>
          <button type="button" class="btn btn-ghost sheet-close" :aria-label="t('Close the menu')" @click="onMenuClose">
            <svg viewBox="0 0 16 16" aria-hidden="true"><path :d="CLOSE_ICON" /></svg>
          </button>
        </div>
        <nav :aria-label="t('Main')">
          <div v-for="g in groups" :key="g.name" class="group">
            <p v-if="g.name" class="kicker group-label">{{ t(g.name) }}</p>
            <RouterLink v-for="item in g.items" :key="item.path" :to="item.path" class="nav-row">
              <svg viewBox="0 0 16 16" aria-hidden="true"><path :d="item.nav.icon" /></svg>
              <span>{{ t(item.nav.label) }}</span>
            </RouterLink>
          </div>
        </nav>
        <div class="sidebar-foot">
          <button v-if="showAsk" type="button" class="sidebar-ask" data-ask-open aria-keyshortcuts="/" @click="onAsk">
            <span class="ask-label">
              <svg viewBox="0 0 16 16" aria-hidden="true"><path :d="ASK_ICON" /></svg>
              {{ t('Ask') }}
            </span>
            <kbd aria-hidden="true">/</kbd>
          </button>
          <!-- the frame's own EN/KO + theme row: in the flow here, never floating over a page's own
               action buttons (it used to sit as an absolute overlay in the top corner — a Playwright
               click on "Generate report" landed on it instead). Phone keeps its own top-bar copy. -->
          <div class="sidebar-tools">
            <GwLangToggle />
            <GwThemeToggle />
          </div>
          <div v-if="user" class="sidebar-user">
            <div class="who-text">
              <span class="who">{{ user.name }}</span>
              <span class="role">{{ t(user.role) }}</span>
            </div>
            <button type="button" class="btn btn-ghost signout" :disabled="signingOut" @click="onSignOut">{{ t('Sign out') }}</button>
          </div>
        </div>
      </aside>

      <div class="main-col">
        <div class="page-body"><slot /></div>
        <div class="status-strip">
          <span class="dot" aria-hidden="true" />
          <b>{{ t('Live') }}</b>
          <span class="sep">·</span>
          <span>{{ t('updated {time}', { time: clockTime(statusState.updatedAt) }) }}</span>
          <span class="sep">·</span>
          <span>{{ host }}</span>
          <template v-for="(f, i) in statusState.facts" :key="i">
            <span class="sep">·</span>
            <span>{{ f }}</span>
          </template>
        </div>
      </div>
    </div>
    <GwAsk v-if="showAsk" />
  </div>
</template>

<style scoped>
/* ---------- the frame: a bordered sheet with four small corner ticks, inset into the page's own
   grid-margin body (app.css draws the grid itself; this is only the sheet and its ticks). ---------- */
.shell-frame {
  position: relative;
  max-width: 1440px;
  margin: 0 auto;
  background: var(--ground);
  border: 1px solid var(--border-strong);
  border-radius: 2px;
  overflow: hidden;
  /* fills the viewport (minus body's own 20px grid-margin padding, top and bottom — app.css §3) even
     on a short page, so the status strip lands at the frame's true foot, not mid-page; min-height (not
     height) still lets a tall page push the frame past the viewport instead of clipping it.
     display:flex + flex:1 below (not a %-height chain) is what actually makes that min-height reach
     .page-body/.status-strip: a child's %-height only resolves against a parent with a *definite*
     height, and min-height alone never counts as definite — flex-grow does not have that limit. */
  min-height: calc(100dvh - 40px);
  display: flex;
  flex-direction: column;
}
.tick-tl, .tick-tr, .tick-bl, .tick-br {
  position: absolute; width: 9px; height: 9px; border: 0 solid var(--border-strong); z-index: 5; pointer-events: none;
}
.tick-tl { top: -1px; left: -1px; border-top-width: 1px; border-left-width: 1px; }
.tick-tr { top: -1px; right: -1px; border-top-width: 1px; border-right-width: 1px; }
.tick-bl { bottom: -1px; left: -1px; border-bottom-width: 1px; border-left-width: 1px; }
.tick-br { bottom: -1px; right: -1px; border-bottom-width: 1px; border-right-width: 1px; }

.shell { display: flex; flex: 1; min-height: 0; }
.brand { display: flex; align-items: center; gap: 10px; min-width: 0; }
.name { font-weight: 600; white-space: nowrap; color: var(--text); }
.host { font-family: var(--font-mono); font-size: var(--fs-meta, 12px); color: var(--faint); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.person { font-weight: 500; }

/* ---------- plain: sign-in, setup ---------- */
.plain-frame { min-height: calc(100dvh - 40px); }
.topbar { display: flex; align-items: center; justify-content: space-between; gap: 16px; width: min(1040px, 100% - 64px); height: 56px; margin: 0 auto; }
.topbar .brand .host::before { content: "·"; margin-right: 10px; color: var(--faint); }
.who { display: flex; align-items: center; gap: 8px; min-width: 0; }
.column { width: min(1040px, 100% - 64px); margin: 0 auto; padding: 24px 0 64px; }

/* ---------- sidebar ---------- */
.sidebar { width: 240px; flex: none; border-right: 1px solid var(--border); padding: 20px 16px; display: flex; flex-direction: column; }
.sidebar-brand { display: flex; align-items: flex-start; gap: 10px; padding-bottom: 18px; min-width: 0; }
.sidebar-brand .mark {
  width: 28px; height: 28px; flex: none; border-radius: var(--radius-control);
  border: 1px solid var(--border-strong); display: flex; align-items: center; justify-content: center;
}
.sidebar-brand .mark :deep(.gw-mark) { width: 16px; height: 16px; }
.brand-text { display: grid; min-width: 0; line-height: 18px; }
.brand-text .host { font-size: 11px; }
.sheet-close { display: none; }

nav { display: flex; flex-direction: column; }
.group + .group { margin-top: 10px; }
.group-label.kicker { margin: 10px 4px 8px; }
.group:first-of-type .group-label.kicker { margin-top: 4px; }
.nav-row {
  display: flex; align-items: center; gap: 10px;
  height: var(--nav-row, 36px); padding: 0 8px; margin: 0 -8px;
  border-radius: var(--radius-control);
  font-size: 14px; color: var(--muted);
  border-left: 2px solid transparent;
  text-decoration: none;
}
.nav-row svg { width: 16px; height: 16px; flex: none; opacity: .85; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
.nav-row[aria-current="page"] { background: var(--raised); color: var(--text); }
:root[data-theme="dark"] .nav-row[aria-current="page"] { border-left-color: var(--accent); }
:root[data-theme="light"] .nav-row[aria-current="page"] { border-left-color: var(--selected-fill); }

.sidebar-foot { margin-top: auto; display: flex; flex-direction: column; }
.sidebar-ask {
  display: flex; justify-content: space-between; align-items: center; width: 100%;
  height: auto; padding: 10px 8px; margin: 0; border: 0; border-top: 1px solid var(--border); border-radius: 0;
  background: none; color: var(--muted); font: inherit; font-size: 14px; cursor: pointer;
}
.sidebar-ask:hover { color: var(--text); }
.ask-label { display: flex; align-items: center; gap: 10px; }
.ask-label svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
.sidebar-ask kbd { font-family: var(--font-mono); font-size: 11px; color: var(--faint); border: 1px solid var(--border-strong); border-radius: 3px; padding: 1px 5px; }
/* EN/KO + theme, in the flow: a plain row in the footer, never floating over a page's own controls */
.sidebar-tools { display: flex; align-items: center; gap: 4px; padding: 8px 8px 0; }
.sidebar-tools :deep(.lang-toggle) { padding-left: 0; }
.sidebar-user { display: flex; justify-content: space-between; align-items: center; gap: 10px; padding: 10px 8px 0; border-top: 1px solid var(--border); margin-top: 8px; }
.who-text { display: grid; min-width: 0; line-height: 18px; }
.who-text .who { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text); }
.role { color: var(--faint); font-size: 11px; text-transform: capitalize; }
.signout { height: auto; padding: 0; font-family: var(--font-mono); font-size: 11px; letter-spacing: 0.04em; text-transform: uppercase; color: var(--muted); }
.signout:hover { color: var(--text); }
:global(:root[lang="ko"]) .signout { letter-spacing: 0; text-transform: none; }

/* ---------- main column ----------
   The shell supplies the page's padding here (every page needs nothing of its own): top and sides,
   no bottom — the status strip's own margin-top makes the gap above it. flex:1 on the page body (not
   on the strip) is what pins the strip to the frame's true foot on a short page (fix 3). */
.main-col { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.page-body { flex: 1; min-width: 0; padding: var(--page-pad, 28px) var(--page-pad, 28px) 0; }

/* ---------- status strip ---------- */
.status-strip {
  margin-top: 28px;
  height: 32px; padding: 0 var(--page-pad, 28px);
  border-top: 1px solid var(--border);
  display: flex; align-items: center; gap: 8px;
  font-family: var(--font-mono); font-size: 11px; color: var(--faint);
  white-space: nowrap; overflow: hidden;
}
.status-strip .dot { width: 5px; height: 5px; flex: none; border-radius: 50%; background: var(--accent); }
:root[data-theme="light"] .status-strip .dot { background: var(--selected-fill); }  /* lime on cream is too faint: black, like the chart's live dot */
.status-strip b { color: var(--text); font-weight: 500; }
.status-strip .sep { color: var(--border-strong); }

.topbar-phone, .sheet-close, .ask-icon { display: none; }
.menu-toggle { display: none; }

@media (max-width: 860px) {
  .topbar-phone {
    display: flex; align-items: center; justify-content: space-between;
    height: 48px; padding: 0 8px 0 16px; background: var(--ground); border-bottom: 1px solid var(--border);
    position: sticky; top: 0; z-index: 10;
  }
  .topbar-phone .left { display: flex; align-items: center; gap: 10px; min-width: 0; }
  .phone-title { flex: 1; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .phone-actions { display: flex; align-items: center; gap: 2px; }
  .ask-icon { display: inline-flex; width: 44px; height: 44px; padding: 0; align-items: center; justify-content: center; }
  .ask-icon svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
  .menu-toggle { display: inline-flex; width: 44px; height: 44px; padding: 0; align-items: center; justify-content: center; }
  .menu-toggle svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; }

  /* the sidebar becomes a full-height sheet; the sidebar-ask row has its own phone-top button, so it drops here */
  .sidebar {
    position: fixed; inset: 0; z-index: 20; width: 100%;
    background: var(--ground); padding: 8px 16px 16px;
    transform: translateX(-100%); transition: transform var(--t-ui, 200ms) var(--ease-out, ease);
  }
  .sidebar.open { transform: none; }
  .sidebar-brand { height: 48px; padding: 0; margin-bottom: 8px; }
  .sheet-close { display: inline-flex; width: 36px; height: 36px; padding: 0; margin-left: auto; align-items: center; justify-content: center; }
  .sheet-close svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; }
  .nav-row { height: 44px; }
  .sidebar-ask { display: none; }
  /* the phone top bar already carries EN/KO + theme; no need for a second copy in the menu sheet */
  .sidebar-tools { display: none; }
  .sidebar-user { margin-top: auto; padding-top: 10px; border-top: 1px solid var(--border); }

  .topbar { width: calc(100% - 32px); }
  .topbar .host { display: none; }
  .topbar .brand { flex: none; }
  .topbar { gap: 12px; }
  .who { flex: 1 1 auto; justify-content: flex-end; gap: 4px; }
  .who .person { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .who .btn { flex: none; }
  .column { width: calc(100% - 32px); padding-top: 16px; }
  .status-strip { margin-top: 20px; }
}

/* phone: the frame and its ticks drop entirely — full-bleed, per the direction's own rule */
@media (max-width: 480px) {
  /* body drops its own 20px grid-margin padding at this width (app.css §3), so the frame's floor
     is the bare viewport height here, not viewport-minus-margin. */
  .shell-frame, .plain-frame { min-height: 100dvh; }
  .shell-frame { border: none; border-radius: 0; max-width: none; }
  .tick-tl, .tick-tr, .tick-bl, .tick-br { display: none; }
  .status-strip { height: 28px; margin-top: 16px; }
}
</style>
