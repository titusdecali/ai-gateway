import type { MasterKey, SecretContext } from './vault'

// A cloud key store answers each unwrap over the network. Without a cache, every model call and every
// judge call would make one request: added latency, key-store quota use, and an outage whenever the
// store is slow. Unwrapped data keys are kept in memory for a short time instead.

/** How long an unwrapped data key is kept. Short, so a key that is retired or deleted at the key store stops working soon. */
export const DATA_KEY_CACHE_TTL_MS = 5 * 60 * 1000
/** Most entries kept. A gateway has a few dozen provider keys, so this only bounds a bad case. */
export const DATA_KEY_CACHE_MAX_ENTRIES = 500

/**
 * Wraps a master key whose unwrap goes over the network. Only finished values are stored, never a
 * pending promise, because a Workers request must not wait on another request's promise.
 * An entry is keyed by the wrapped value and the row it belongs to.
 */
export function cachedMasterKey(inner: MasterKey, now: () => number = Date.now): MasterKey {
  const entries = new Map<string, { dataKey: Uint8Array; expiresAt: number }>()
  const keyOf = (wrapped: string, context?: SecretContext) => `${wrapped}\n${context ? `${context.id}\n${context.provider}` : ''}`
  return {
    driver: inner.driver,
    wrap: (dataKey, context) => inner.wrap(dataKey, context),
    async unwrap(wrapped, context) {
      const k = keyOf(wrapped, context)
      const hit = entries.get(k)
      if (hit && hit.expiresAt > now()) return hit.dataKey.slice()
      entries.delete(k)
      const dataKey = await inner.unwrap(wrapped, context)
      entries.set(k, { dataKey: dataKey.slice(), expiresAt: now() + DATA_KEY_CACHE_TTL_MS })
      // Oldest first: a Map keeps insertion order.
      while (entries.size > DATA_KEY_CACHE_MAX_ENTRIES) entries.delete(entries.keys().next().value!)
      return dataKey
    },
    forget(wrapped) {
      for (const k of [...entries.keys()]) if (k.startsWith(`${wrapped}\n`)) entries.delete(k)
      inner.forget?.(wrapped)
    },
  }
}
