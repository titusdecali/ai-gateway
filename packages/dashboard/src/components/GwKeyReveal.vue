<script setup lang="ts">
import { computed } from 'vue'
import { TIERS } from '../api'
import { shortDate } from '../format'
import { t } from '../i18n'
import { tierName } from '../models-logic'
import GwCopy from './GwCopy.vue'

// A new access key, shown once, with what a person needs to use it: the gateway address, and when
// the key stops. Setup's app step, Add app and the New access key panel all show it, so the three agree.
//   <GwKeyReveal :token="made.token" :title="t('Access key for {app}', { app })" :expires-at="made.expires_at" :one-app="true" :allowed-tiers="made.allowed_tiers" />
const props = withDefaults(defineProps<{
  token: string
  title: string
  expiresAt: number | null
  /** The key allows exactly one app, with no "*". The gateway then needs no app header (an OpenAI client works as is). */
  oneApp: boolean
  /** The model choices the key allows (its allowed_tiers). null or left out: all of them. */
  allowedTiers?: string[] | null
}>(), { allowedTiers: null })

const address = computed(() => `${typeof location === 'undefined' ? '' : location.origin}/v1`)
// What to type in an app's model box. The gateway refuses a model choice the key does not allow,
// refuses a model ID when the key is limited to model choices, and ignores the field when the key
// allows exactly one choice (it always uses that one).
const modelLine = computed(() => {
  const tiers = props.allowedTiers
  if (!tiers || tiers.length === 0 || TIERS.every((x) => tiers.includes(x))) return t('For the model, type fast-smart, or a model ID from the Model list.')
  if (tiers.length === 1) return t('For the model, type anything. This key always uses {choice}.', { choice: tierName(tiers[0]!) })
  return t('For the model, type one of: {ids}.', { ids: tiers.join(', ') })
})
const stops = computed(() => (props.expiresAt === null
  ? t('This access key never expires. Revoke it on the Access keys tab to stop it.')
  : t('This access key stops working on {date}.', { date: shortDate(props.expiresAt) })))
</script>

<template>
  <div class="key-reveal">
    <div class="kr-head">
      <p><strong>{{ title }}</strong></p>
      <GwCopy :text="token" :label="t('Copy access key')" />
    </div>
    <code class="kr-value wash" data-testid="new-token">{{ token }}</code>
    <p class="callout" role="note">{{ t('Copy this access key now and keep it somewhere safe. It is shown only once.') }}</p>
    <p class="muted">{{ stops }}</p>
    <div class="kr-address">
      <div>
        <p class="kicker">{{ t('Gateway address') }}</p>
        <code class="kr-value">{{ address }}</code>
      </div>
      <GwCopy :text="address" :label="t('Copy address')" />
    </div>
    <p v-if="oneApp" class="muted">{{ t('Paste the key and this address into any app that asks for an OpenAI key and address.') }} {{ modelLine }}</p>
    <p v-else class="muted">{{ t('This access key allows more than one app, so each call names its app. The example code shows how.') }}</p>
  </div>
</template>

<style scoped>
/* a value box: solid border, not dashed — it frames content, it is not a thing to act on (§6). */
.key-reveal { display: grid; gap: 10px; padding: 16px; border: 1px solid var(--border); border-radius: var(--radius-card); background: var(--raised); }
.key-reveal p { margin: 0; font-size: 14px; }
.kr-head, .kr-address { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.kr-address { padding-top: 10px; border-top: 1px solid var(--border); }
.kr-value { font-family: var(--font-mono); font-size: 13px; word-break: break-all; user-select: all; }
.kicker { margin: 0; }
/* B4: a one-shot wash over the new key's secret, firing once on mount — never again for that key. */
.kr-value.wash { position: relative; }
.kr-value.wash::after {
  content: ""; position: absolute; inset: 0; border-radius: 2px; pointer-events: none;
  background: var(--highlight); opacity: 0.3;
  animation: wash-out 400ms var(--ease-out, ease) forwards;
}
@keyframes wash-out { to { opacity: 0; } }
/* the animation is zeroed globally (app.css), but its base opacity:0.3 would otherwise persist
   as a permanent tint with no animation to clear it, so reduced motion sets it to 0 explicitly. */
@media (prefers-reduced-motion: reduce) { .kr-value.wash::after { opacity: 0; } }
</style>
