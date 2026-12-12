import { reactive } from 'vue'

// The status strip's per-page facts (components/GwShell.vue renders the strip itself). The frame's
// own line always carries a live dot, "Live", "updated HH:MM:SS" and the gateway address; a page
// may add up to 3 short facts of its own after them (Overview: calls, blocked, error rate), each
// one already translated text (the caller runs its own numbers through i18n's t() first).
// GwShell clears the facts on every navigation, so a fact never survives onto a page that did not
// set it; a kept-alive page (App.vue's KeepAlive) that wants its facts back sets them again on
// `onActivated`, the same place it already re-reads its numbers (use-load.ts onShow).
const MAX_FACTS = 3

export const statusState = reactive({ facts: [] as string[], updatedAt: Date.now() })

/** Replaces the page's facts and marks the strip as just refreshed. Facts past the 3rd are dropped. */
export function setStatus(facts: string[]): void {
  statusState.facts = facts.slice(0, MAX_FACTS)
  statusState.updatedAt = Date.now()
}

/** Back to the frame's own line, with nothing left from the last page. */
export function clearStatus(): void {
  statusState.facts = []
  statusState.updatedAt = Date.now()
}

/** "17:50:48": 24-hour, the same clock in both languages (the status strip's own figures stay mono, not translated). */
export function clockTime(ms: number): string {
  return new Date(ms).toLocaleTimeString('en-GB')
}
