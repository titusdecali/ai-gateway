import { reactive } from 'vue'

// Short notes after an action, read out by screen readers: "Key saved", "Token revoked".
// The result that matters stays on the page next to the control; a toast only confirms it.

export interface Toast { id: number; text: string; tone: 'info' | 'error' }

// Long enough to read a short sentence twice.
const TOAST_MS = 5000

export const toasts = reactive<Toast[]>([])
let next = 1

export function toast(text: string, tone: Toast['tone'] = 'info'): void {
  const id = next++
  toasts.push({ id, text, tone })
  setTimeout(() => dismiss(id), TOAST_MS)
}

export function dismiss(id: number): void {
  const i = toasts.findIndex((t) => t.id === id)
  if (i >= 0) toasts.splice(i, 1)
}
