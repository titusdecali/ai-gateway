import { describe, expect, it } from 'vitest'
import { count, DASH, duration, money, plural } from '../src/format'
import { logTime } from '../src/pages/logs/log-text'
import { actorName } from '../src/reports'

// The figures Overview and Logs print.
describe('money and numbers on the report screens', () => {
  it('prints a month of spend and one call cost', () => {
    expect(money(52.7312)).toBe('$52.73')
    expect(money(12480.5)).toBe('$12,480.50')
    expect(money(0.00276)).toBe('$0.0028')
    expect(money(0)).toBe('$0.00')
  })
  it('prints counts with separators, and a dash only for a missing value', () => {
    expect(count(4779)).toBe('4,779')
    expect(count(0)).toBe('0')
    expect(count(null)).toBe(DASH)
    expect(plural(1, 'call')).toBe('1 call')
    expect(plural(1204, 'call')).toBe('1,204 calls')
  })
  it('prints latency in ms under a second and in seconds above', () => {
    expect(duration(840)).toBe('840 ms')
    expect(duration(12400)).toBe('12.4 s')
  })
  it('prints a log time with seconds, and the day when it is not today', () => {
    const now = new Date(2026, 10, 18, 15, 0).getTime()
    expect(logTime(new Date(2026, 10, 18, 14, 52, 7).getTime(), now)).toBe('14:52:07')
    expect(logTime(new Date(2026, 10, 9, 8, 5, 0).getTime(), now)).toBe('9 Nov 08:05:00')
  })
  it('shows a person by name, an agent by its name, and an unknown person by a short id', () => {
    const people = new Map([['5f0c2a1e-1111-4222-8333-944455556666', { id: '5f0c2a1e-1111-4222-8333-944455556666', email: 'mira.okafor@larkspurfreight.com', name: 'Mira Okafor', role: 'engineer' as const }]])
    expect(actorName('5f0c2a1e-1111-4222-8333-944455556666', people)).toBe('Mira Okafor')
    expect(actorName('invoice-reader', people)).toBe('invoice-reader')
    expect(actorName('0b9d77aa-1111-4222-8333-944455556666', people)).toBe('0b9d77aa…')
    expect(actorName(null, people)).toBeNull()
  })
})
