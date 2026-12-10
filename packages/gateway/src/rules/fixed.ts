import type { RuleRow } from '../db/types'
import { findApiKey, findCardNumber } from './detect'
import { estimateTokens } from './text'

// A denied pattern is run on at most this much of the start of the prompt, and the same amount of
// its end. JavaScript cannot stop a slow regular expression, so the input size is the only limit
// the gateway can set.
export const PATTERN_SCAN_CHARS = 200_000

export interface RuleInput {
  /** All prompt text of the call. */
  text: string
  purpose: string | null
  /** The output limit the caller asked for. null = none. */
  maxOutputTokens: number | null
  /** Catalog id of the model the call would use. */
  model: string
}

// Cache compiled deny patterns so we do not rebuild them on every call.
// Map preserves insertion order; when full we delete the oldest entry.
const denyPatternCache = new Map<string, RegExp>()
const MAX_DENY_CACHE = 500

const stringList = (v: unknown): string[] | null => (Array.isArray(v) && v.every((x) => typeof x === 'string') ? v as string[] : null)
const limitOf = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/**
 * True when a fixed rule matches the call. Judged rules are not checked here.
 * It never throws. A rule whose stored settings cannot be read does not match: a broken rule
 * must not block calls or take the gateway down.
 */
export function checkFixed(rule: RuleRow, input: RuleInput): boolean {
  try {
    const parsed: unknown = JSON.parse(rule.settings)
    const s = (typeof parsed === 'object' && parsed !== null ? parsed : {}) as Record<string, unknown>
    switch (rule.kind) {
      case 'allow_models': {
        const models = stringList(s.models)
        return models !== null && !models.includes(input.model)
      }
      case 'deny_models': {
        const models = stringList(s.models)
        return models !== null && models.includes(input.model)
      }
      case 'max_input_tokens': {
        const limit = limitOf(s.limit)
        return limit !== null && estimateTokens(input.text) > limit
      }
      case 'max_output_tokens': {
        const limit = limitOf(s.limit)
        return limit !== null && input.maxOutputTokens !== null && input.maxOutputTokens > limit
      }
      case 'deny_pattern': {
        if (typeof s.pattern !== 'string' || typeof s.flags !== 'string') return false
        const key = `${s.pattern}\u0000${s.flags}`
        let re = denyPatternCache.get(key)
        if (!re) {
          if (denyPatternCache.size >= MAX_DENY_CACHE) {
            const oldest = denyPatternCache.keys().next().value!
            denyPatternCache.delete(oldest)
          }
          denyPatternCache.set(key, new RegExp(s.pattern, s.flags))
          re = denyPatternCache.get(key)!
        }
        re.lastIndex = 0
        if (input.text.length <= PATTERN_SCAN_CHARS) return re.test(input.text)
        // A longer prompt is checked at its start and at its end, so padding at either end hides nothing.
        // Text in the middle of a prompt over twice the scan size is not checked.
        return re.test(input.text.slice(0, PATTERN_SCAN_CHARS)) || re.test(input.text.slice(-PATTERN_SCAN_CHARS))
      }
      case 'detect_card': return findCardNumber(input.text)
      case 'detect_api_key': return findApiKey(input.text)
      case 'require_purpose': return input.purpose === null || input.purpose.trim() === ''
      default: return false
    }
  } catch {
    return false
  }
}
