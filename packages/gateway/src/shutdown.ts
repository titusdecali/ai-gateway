// Clean stop. On SIGTERM or SIGINT the gateway takes no new connections, lets the calls in flight
// and the deferred work (log writes, alert emails) finish, closes the database, and exits.

/** Hosts send SIGKILL after 30 s by default (Docker, Kubernetes). 25 s leaves time to close the database. */
export const SHUTDOWN_TIMEOUT_MS = 25_000
/** Keep-alive connections that go idle during shutdown are closed this often. */
const IDLE_SWEEP_MS = 500

/** Promises from `deps.defer`. Failures are logged, so no one has to catch them. */
export class DeferredWork {
  private readonly open = new Set<Promise<unknown>>()
  get size() { return this.open.size }

  add(p: Promise<unknown>): void {
    const tracked: Promise<unknown> = p
      .catch((e) => console.error('Deferred work failed:', e instanceof Error ? `${e.name}: ${e.message}` : 'unknown error'))
      .finally(() => { this.open.delete(tracked) })
    this.open.add(tracked)
  }

  /** Resolves when nothing is open. Work added while waiting is waited for too. */
  async settled(): Promise<void> {
    while (this.open.size > 0) await Promise.allSettled([...this.open])
  }
}

export interface ShutdownServer {
  close(callback?: (err?: Error) => void): unknown
  closeIdleConnections?(): void
  closeAllConnections?(): void
}

export interface ShutdownOptions {
  server: ShutdownServer
  work: DeferredWork
  closeDb: () => Promise<void>
  exit: (code: number) => void
  /** Called first. Stops timers that start new work. */
  stopTimers?: () => void
  timeoutMs?: number
}

/** Returns the shutdown function. Calling it twice runs the shutdown once. */
export function createShutdown(o: ShutdownOptions): () => Promise<void> {
  const timeoutMs = o.timeoutMs ?? SHUTDOWN_TIMEOUT_MS
  let running: Promise<void> | null = null
  return () => running ??= (async () => {
    console.log('AI Gateway is shutting down. It finishes open requests first.')
    o.stopTimers?.()
    const closed = new Promise<void>((resolve) => { o.server.close(() => resolve()) })
    o.server.closeIdleConnections?.()
    const sweep = setInterval(() => o.server.closeIdleConnections?.(), IDLE_SWEEP_MS)
    let timer: ReturnType<typeof setTimeout> | undefined
    const outcome = await Promise.race([
      closed.then(() => o.work.settled()).then(() => 'done' as const),
      new Promise<'timeout'>((resolve) => { timer = setTimeout(() => resolve('timeout'), timeoutMs) }),
    ])
    clearTimeout(timer)
    clearInterval(sweep)
    if (outcome === 'timeout') {
      console.warn(`${o.work.size} pieces of work were still open after ${timeoutMs / 1000} s. They are cut off; their log rows may be missing.`)
      o.server.closeAllConnections?.()
    }
    try { await o.closeDb() } catch { console.error('The database did not close cleanly.') }
    o.exit(0)
  })()
}
