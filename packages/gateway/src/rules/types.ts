export const RULE_KINDS = [
  'allow_models', 'deny_models', 'max_input_tokens', 'max_output_tokens',
  'deny_pattern', 'detect_card', 'detect_api_key', 'require_purpose', 'judged',
] as const
export type RuleKind = (typeof RULE_KINDS)[number]

export const RULE_ACTIONS = ['block', 'flag'] as const
export type RuleAction = (typeof RULE_ACTIONS)[number]

/**
 * One rule that matched a call. Stored in the call's log row. It holds the rule id, the kind,
 * the action, and the judge's number. It never holds the text that matched.
 */
export interface RuleHit { rule_id: string; kind: RuleKind | 'judge'; action: RuleAction; p_yes?: number; note?: string }

export interface NewRule {
  name: string
  enabled: boolean
  /** null = every call. Else a namespace prefix: `billing` covers `billing` and `billing.*`. */
  scopeNamespace: string | null
  kind: RuleKind
  /** Shape depends on the kind. See validateSettings in admin.ts. */
  settings: unknown
  action: RuleAction
}

export const JUDGE_ADAPTERS = ['chat', 'jev'] as const
export type JudgeAdapter = (typeof JUDGE_ADAPTERS)[number]

export interface JudgeSettings {
  adapter: JudgeAdapter
  /** Catalog id of the judge model. null = judged rules are skipped. */
  model: string | null
  /** Catalog id of the model asked when the first judge is unsure. null = no second judge. */
  secondModel: string | null
  /** At or below `low` the rule is not broken. At or above `high` it is. Between them the answer is unsure. */
  low: number
  high: number
  timeoutMs: number
  /** What happens to the call when the judge cannot be asked or its answer cannot be read. */
  onFailure: 'flag' | 'block'
}
