export type Verdict = 'broken' | 'ok' | 'unsure'

/**
 * At or above `high` the rule is broken. At or below `low` it is not. Between them the judge is unsure.
 * A number that is not a number is unsure.
 */
export function verdict(pYes: number, low: number, high: number): Verdict {
  if (pYes >= high) return 'broken'
  if (pYes <= low) return 'ok'
  return 'unsure'
}
