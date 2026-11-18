import { readUsage } from '../../cost'
import { readBody, timedFetch } from '../../providers/http'
import { ProviderError } from '../../providers/types'
import { clamp01, JudgeError, toJudgeError, type Judge, type JudgeAnswer } from './types'

// Jev is served by OpenRouter at this path. The maker's docs and the research notes give this shape.
// The path is the "TypeSafe-compatible" one. The native `/api/alpha/decisions` path is marked alpha.
const JEV_URL = 'https://openrouter.ai/api/v1/systemone'

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Jev judge. One request holds one yes/no question per rule. The answer is a 0..1 number per question. */
export function jevJudge(providerModelId: string, apiKey: string, fetchFn: typeof fetch): Judge {
  return {
    async ask(questions, promptText, timeoutMs): Promise<JudgeAnswer> {
      const body = {
        model: providerModelId,
        state: promptText,
        questions: Object.fromEntries(questions.map((q) => [q.id, { type: 'noul', instructions: `Does this text break the rule: ${q.rule}?` }])),
      }
      let raw: string
      try {
        const { res, stop } = await timedFetch(fetchFn, JEV_URL, {
          method: 'POST',
          headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }, timeoutMs)
        try {
          if (!res.ok) throw new ProviderError(res.status, '')
          raw = await readBody(res)
        } finally {
          stop()
        }
      } catch (e) {
        throw toJudgeError(e)
      }

      let json: unknown
      try { json = JSON.parse(raw) } catch { throw new JudgeError('bad answer') }
      if (!isObject(json) || !isObject(json.answers)) throw new JudgeError('bad answer')
      const pYes = new Map<string, number>()
      for (const q of questions) {
        const a = Object.hasOwn(json.answers, q.id) ? json.answers[q.id] : undefined
        if (!isObject(a) || typeof a.noul !== 'number' || !Number.isFinite(a.noul)) throw new JudgeError('bad answer')
        pYes.set(q.id, clamp01(a.noul))
      }
      const u = isObject(json.usage) ? json.usage : {}
      const cost = typeof u.cost === 'number' && Number.isFinite(u.cost) && u.cost >= 0 ? u.cost : null
      const usage = readUsage({ prompt_tokens: u.input_tokens, completion_tokens: u.output_tokens }, () => cost)
      return { pYes, usage }
    },
  }
}
