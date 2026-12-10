import { createServer, request, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, expect, test, vi } from 'vitest'
import { createShutdown, DeferredWork } from '../src/shutdown'

afterEach(() => { vi.restoreAllMocks() })

const quiet = () => { vi.spyOn(console, 'log').mockImplementation(() => {}); vi.spyOn(console, 'warn').mockImplementation(() => {}) }

/** A server whose handler answers when `finish()` is called. */
async function slowServer() {
  let finish!: () => void
  const gate = new Promise<void>((r) => { finish = r })
  const server = createServer((_req, res) => { void gate.then(() => res.end('done')) })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const port = (server.address() as AddressInfo).port
  const get = () => new Promise<string>((resolve, reject) => {
    request({ port, host: '127.0.0.1', agent: false }, (res) => { let t = ''; res.on('data', (d) => { t += d }); res.on('end', () => resolve(t)) }).on('error', reject).end()
  })
  return { server, port, finish, get }
}

const tick = (ms = 50) => new Promise((r) => setTimeout(r, ms))

test('shutdown stops new connections, waits for an open request and for deferred work, closes the database, then exits 0', async () => {
  quiet()
  const { server, port, finish, get } = await slowServer()
  const work = new DeferredWork()
  let releaseWork!: () => void
  work.add(new Promise<void>((r) => { releaseWork = r }))
  const order: string[] = []
  const inFlight = get().then((t) => { order.push('request'); return t })
  await tick()
  const exit = vi.fn()
  const closeDb = vi.fn(async () => { order.push('db') })
  const done = createShutdown({ server, work, closeDb, exit, timeoutMs: 5000 })()
  await tick()
  // New connections are refused while the old request is still open.
  await expect(new Promise((resolve, reject) => { request({ port, host: '127.0.0.1', agent: false }, resolve).on('error', reject).end() })).rejects.toThrow()
  expect(exit).not.toHaveBeenCalled()
  finish()
  expect(await inFlight).toBe('done')
  await tick()
  expect(closeDb).not.toHaveBeenCalled() // deferred work is still running
  releaseWork()
  await done
  expect(order).toEqual(['request', 'db'])
  expect(exit).toHaveBeenCalledExactlyOnceWith(0)
})

test('shutdown gives up after the time limit, still closes the database, and exits 0', async () => {
  quiet()
  const { server, get } = await slowServer()
  const work = new DeferredWork()
  work.add(new Promise<void>(() => {}))
  void get().catch(() => {})
  await tick()
  const exit = vi.fn()
  const closeDb = vi.fn(async () => {})
  await createShutdown({ server, work, closeDb, exit, timeoutMs: 200 })()
  expect(closeDb).toHaveBeenCalledOnce()
  expect(exit).toHaveBeenCalledExactlyOnceWith(0)
})

test('timeout warning includes the number of open work items', async () => {
  quiet()
  const { server } = await slowServer()
  const work = new DeferredWork()
  work.add(new Promise<void>(() => {}))
  work.add(new Promise<void>(() => {}))
  work.add(new Promise<void>(() => {}))
  await tick()
  const exit = vi.fn()
  const closeDb = vi.fn(async () => {})
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  await createShutdown({ server, work, closeDb, exit, timeoutMs: 200 })()
  expect(warn).toHaveBeenCalledOnce()
  expect(warn.mock.calls[0]![0]).toContain('3 pieces of work')
})

test('a second signal while shutting down does nothing more', async () => {
  quiet()
  const { server } = await slowServer()
  const exit = vi.fn()
  const closeDb = vi.fn(async () => {})
  const args = { server, work: new DeferredWork(), closeDb, exit, timeoutMs: 1000 }
  const shutdown = createShutdown(args)
  await Promise.all([shutdown(), shutdown()])
  expect(closeDb).toHaveBeenCalledOnce()
  expect(exit).toHaveBeenCalledOnce()
})

test('a failing deferred promise does not stop shutdown', async () => {
  quiet()
  const { server } = await slowServer()
  const work = new DeferredWork()
  const failing = Promise.reject(new Error('boom'))
  work.add(failing)
  const exit = vi.fn()
  await createShutdown({ server: server as Server, work, closeDb: async () => {}, exit, timeoutMs: 1000 })()
  expect(exit).toHaveBeenCalledWith(0)
})

test('DeferredWork forgets a promise when it settles, and reports a failure by name only', async () => {
  const err = vi.spyOn(console, 'error').mockImplementation(() => {})
  const work = new DeferredWork()
  work.add(Promise.resolve())
  work.add(Promise.reject(new Error('secret-value')))
  await work.settled()
  await tick(0)
  expect(work.size).toBe(0)
  expect(err).toHaveBeenCalledOnce()
  expect(String(err.mock.calls[0]!.join(' '))).toContain('Error: secret-value')
})
