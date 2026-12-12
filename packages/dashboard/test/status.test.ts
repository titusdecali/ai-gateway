import { describe, expect, it } from 'vitest'
import { clearStatus, clockTime, setStatus, statusState } from '../src/status'

describe('status', () => {
  it('keeps at most 3 facts, dropping the rest', () => {
    setStatus(['a', 'b', 'c', 'd'])
    expect(statusState.facts).toEqual(['a', 'b', 'c'])
  })

  it('replaces the facts on every call, and marks the strip as just refreshed', () => {
    const before = statusState.updatedAt
    setStatus(['one'])
    expect(statusState.facts).toEqual(['one'])
    expect(statusState.updatedAt).toBeGreaterThanOrEqual(before)
  })

  it('clears back to no facts', () => {
    setStatus(['x', 'y'])
    clearStatus()
    expect(statusState.facts).toEqual([])
  })

  it('reads a time as 24-hour HH:MM:SS', () => {
    const d = new Date(2026, 0, 1, 7, 5, 9).getTime()
    expect(clockTime(d)).toBe('07:05:09')
  })
})
