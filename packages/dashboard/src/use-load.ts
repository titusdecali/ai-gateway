import { onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, type Ref } from 'vue'
import { ApiError } from './api'

// One loader for a list or an answer: it keeps the last good data while it loads again, and keeps
// the gateway's own error (message and fix) for the block that failed.
export interface Loader<T> {
  data: Ref<T | null>
  loading: Ref<boolean>
  error: Ref<ApiError | null>
  reload: () => Promise<void>
}

export function useLoad<T>(fetcher: () => Promise<T>, opts: { immediate?: boolean } = {}): Loader<T> {
  const data = ref<T | null>(null) as Ref<T | null>
  const loading = ref(true)
  const error = ref<ApiError | null>(null)

  async function reload() {
    loading.value = true
    error.value = null
    try {
      data.value = await fetcher()
    } catch (e) {
      if (e instanceof ApiError) error.value = e
      else throw e
    } finally {
      loading.value = false
    }
  }

  /** A background refresh: the page keeps showing its data, and a failure leaves it as it was. */
  async function refresh() {
    try {
      data.value = await fetcher()
      error.value = null
    } catch {
      // The data on screen stays. The next refresh or a reload tries again.
    }
  }

  if (opts.immediate !== false) onShow(reload, refresh)
  return { data, loading, error, reload }
}

/** How long a kept page waits before fetching newer data on its own while it is on screen. */
export const REFRESH_MS = 60_000

/**
 * Runs `first` when the page opens. When the person comes back to a kept page (App.vue keeps pages),
 * when the browser tab comes back into view, and every REFRESH_MS while the page is on screen,
 * runs `again` (default: `first`), which should update the page without blanking it.
 */
export function onShow(first: () => unknown, again: () => unknown = first): void {
  let opened = false
  let timer: ReturnType<typeof setInterval> | null = null
  const visible = () => document.visibilityState === 'visible'
  const onVisible = () => { if (visible()) void again() }
  function start() {
    stop()
    timer = setInterval(() => { if (visible()) void again() }, REFRESH_MS)
    document.addEventListener('visibilitychange', onVisible)
  }
  function stop() {
    if (timer) clearInterval(timer)
    timer = null
    document.removeEventListener('visibilitychange', onVisible)
  }
  onMounted(() => { opened = true; void first(); start() })
  // onActivated also runs right after the first mount; only a return counts.
  onActivated(() => { if (opened && !timer) { void again(); start() } })
  onDeactivated(stop)
  onBeforeUnmount(stop)
}
