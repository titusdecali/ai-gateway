import type { Usage } from '../../cost'
import { ProviderError } from '../../providers/types'

export interface JudgeQuestion { id: string; rule: string }
/** `pYes` is 0..1: how likely it is that the prompt breaks the rule. */
export interface JudgeAnswer { pYes: Map<string, number>; usage: Usage }
export interface Judge {
  /** Throws JudgeError. */
  ask(questions: JudgeQuestion[], promptText: string, timeoutMs: number): Promise<JudgeAnswer>
}

/**
 * The message is one of `timeout`, `HTTP <status>`, `bad answer`. It is safe to store:
 * it never holds a key, a URL, or text from the provider's answer.
 */
export class JudgeError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'JudgeError'
  }
}

export const clamp01 = (n: number): number => Math.min(1, Math.max(0, n))

/** Maps a failure from fetch or an adapter to a JudgeError. Status 0 is a timeout or network failure. */
export function toJudgeError(e: unknown): JudgeError {
  if (e instanceof JudgeError) return e
  if (e instanceof ProviderError) return new JudgeError(e.status === 0 ? 'timeout' : `HTTP ${e.status}`)
  return new JudgeError('bad answer')
}
