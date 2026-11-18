import { readUsage, type Usage } from '../cost'

/**
 * Passes a server-sent-event stream through unchanged and reads the `usage`
 * object from its data lines. `done` resolves when the stream ends, the reader
 * cancels, or the upstream fails.
 */
export function tapSSE(body: ReadableStream<Uint8Array>, reportedCost?: (usage: Record<string, unknown>) => number | null): { stream: ReadableStream<Uint8Array>; done: Promise<{ usage: Usage; aborted: boolean }> } {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let rawUsage: unknown
  let finish!: (v: { usage: Usage; aborted: boolean }) => void
  const done = new Promise<{ usage: Usage; aborted: boolean }>((r) => { finish = r })
  const end = (aborted: boolean) => finish({ usage: readUsage(rawUsage, reportedCost), aborted })

  const scan = (text: string) => {
    buffer += text
    let nl: number
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim()
      buffer = buffer.slice(nl + 1)
      if (!line.startsWith('data:')) continue
      const data = line.slice(5).trim()
      if (!data || data === '[DONE]') continue
      try {
        const obj = JSON.parse(data) as { usage?: unknown }
        if (obj.usage) rawUsage = obj.usage
      } catch { /* not JSON: pass it through, nothing to read */ }
    }
  }

  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { value, done: finished } = await reader.read()
        if (finished) {
          // Read what the decoder still holds, then the last line if it had no newline.
          scan(decoder.decode() + '\n')
          controller.close()
          end(false)
          return
        }
        scan(decoder.decode(value, { stream: true }))
        controller.enqueue(value)
      } catch (e) {
        end(true)
        controller.error(e)
      }
    },
    async cancel(reason) {
      end(true)
      await reader.cancel(reason)
    },
  })
  return { stream, done }
}
