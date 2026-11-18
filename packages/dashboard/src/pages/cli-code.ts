// The code a person types on the terminal sign-in page. The gateway's codes are 8 characters from
// an alphabet with no 0, O, 1, I or L (admin/session.ts CODE_ALPHABET). Spaces, dashes and small
// letters are fine, so "abcd efgh" and "ABCD-EFGH" are the same code.

export const CLI_CODE_LENGTH = 8

/** The stored form: no spaces or dashes, capital letters. */
export function normalizeCliCode(text: string): string {
  return text.replace(/[\s-]/g, '').toUpperCase()
}

/** Why the typed text is not a code yet, in one sentence, or null when it can be checked. */
export function cliCodeProblem(text: string): string | null {
  const c = normalizeCliCode(text)
  if (c.length === 0) return 'Type the 8-character code your terminal shows.'
  if (!/^[A-Z0-9]+$/.test(c)) return 'The code has only letters and digits.'
  if (c.length !== CLI_CODE_LENGTH) return `The code has ${CLI_CODE_LENGTH} characters. You typed ${c.length}.`
  return null
}

/** The code as the terminal prints it: two groups of four. */
export function showCliCode(code: string): string {
  const c = normalizeCliCode(code)
  return c.length === CLI_CODE_LENGTH ? `${c.slice(0, 4)}-${c.slice(4)}` : c
}

/** "just now", "40 seconds ago", "1 minute ago", "3 minutes ago". */
export function ageText(ms: number): string {
  const s = Math.floor(Math.max(0, ms) / 1000)
  if (s < 5) return 'just now'
  if (s < 60) return `${s} seconds ago`
  const m = Math.floor(s / 60)
  return m === 1 ? '1 minute ago' : `${m} minutes ago`
}
