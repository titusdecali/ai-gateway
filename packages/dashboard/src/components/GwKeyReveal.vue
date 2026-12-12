<script setup lang="ts">
import { computed } from 'vue'
import { shortDate } from '../format'
import { t } from '../i18n'
import GwCopy from './GwCopy.vue'

// A new access key, shown once, with what a person needs to use it: the gateway address, and when
// the key stops. Setup's app step, Add app and the New access key panel all show it, so the three agree.
//   <GwKeyReveal :token="made.token" :title="t('Access key for {app}', { app })" :expires-at="made.expires_at" :one-app="true" />
const props = defineProps<{
  token: string
  title: string
  expiresAt: number | null
  /** The key allows exactly one app, with no "*". The gateway then needs no app header (an OpenAI client works as is). */
  oneApp: boolean
}>()

const address = computed(() => `${typeof location === 'undefined' ? '' : location.origin}/v1`)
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
    <code class="kr-value" data-testid="new-token">{{ token }}</code>
    <p class="callout" role="note">{{ t('Copy this access key now and keep it somewhere safe. It is shown only once.') }}</p>
    <p class="muted">{{ stops }}</p>
    <div class="kr-address">
      <div>
        <p class="micro">{{ t('Gateway address') }}</p>
        <code class="kr-value">{{ address }}</code>
      </div>
      <GwCopy :text="address" :label="t('Copy address')" />
    </div>
    <p class="muted">{{ oneApp ? t('Paste the key and this address into any app that asks for an OpenAI key and address. For the model, type fast-smart, or a model ID from the Model list.') : t('This access key allows more than one app, so each call names its app. The example code shows how.') }}</p>
  </div>
</template>

<style scoped>
.key-reveal { display: grid; gap: 10px; padding: 16px; border-radius: var(--radius-card); background: var(--raised); }
.key-reveal p { margin: 0; }
.kr-head, .kr-address { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.kr-address { padding-top: 10px; border-top: 1px solid var(--border); }
.kr-value { font-family: var(--font-mono); font-size: 13px; word-break: break-all; user-select: all; }
</style>
