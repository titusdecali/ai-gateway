import { onMounted, ref, type Ref } from 'vue'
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

  if (opts.immediate !== false) onMounted(reload)
  return { data, loading, error, reload }
}
