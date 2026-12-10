// Built-in detectors for the rule block. Both read the text once and never backtrack over it,
// so a long prompt cannot make them slow.

// Payment card numbers have 13 to 19 digits.
const CARD_MIN_DIGITS = 13
const CARD_MAX_DIGITS = 19

const isDigit = (c: number) => c >= 48 && c <= 57
// A space or a dash may sit between two digit groups, as cards are often written.
const isSeparator = (c: number) => c === 32 || c === 45

/** The Luhn check that every payment card number passes. `digits` holds values 0 to 9. */
function luhn(digits: number[]): boolean {
  let sum = 0
  let double = false
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits[i]!
    if (double) { d *= 2; if (d > 9) d -= 9 }
    sum += d
    double = !double
  }
  return sum % 10 === 0
}

/**
 * True when the text holds a number of 13 to 19 digits that passes the Luhn check. Single spaces
 * or dashes between digits are allowed. A longer run of digits is one long number, not a card.
 * A number of only zeros is ignored: it passes the check and is never a card.
 */
export function findCardNumber(text: string): boolean {
  let digits: number[] = []
  const flush = () => {
    const found = digits.length >= CARD_MIN_DIGITS && digits.length <= CARD_MAX_DIGITS && digits.some((d) => d !== 0) && luhn(digits)
    digits = []
    return found
  }
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (isDigit(c)) { if (digits.length <= CARD_MAX_DIGITS) digits.push(c - 48); continue }
    // One separator between two digits keeps the number going. Anything else ends it.
    if (digits.length > 0 && isSeparator(c) && i + 1 < text.length && isDigit(text.charCodeAt(i + 1))) continue
    if (digits.length > 0 && flush()) return true
  }
  return flush()
}

// Shapes of common credentials. Each pattern has one bounded or single repeat and no nested
// repeats. `(?<![A-Za-z0-9])` stops a match in the middle of a word such as "task-list-...".
const KEY_SHAPES: RegExp[] = [
  /(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{20,}/,                        // OpenAI, Anthropic (sk-ant-), OpenRouter (sk-or-), sk-proj-
  /(?<![A-Za-z0-9])AKIA[0-9A-Z]{16}(?![0-9A-Z])/,                 // AWS access key id
  /(?<![A-Za-z0-9])gh[opsur]_[A-Za-z0-9]{30,}/,                   // GitHub tokens
  /(?<![A-Za-z0-9])github_pat_[A-Za-z0-9_]{30,}/,                 // GitHub fine-grained token
  /(?<![A-Za-z0-9])xox[baprs]-[A-Za-z0-9-]{20,}/,                 // Slack tokens
  /(?<![A-Za-z0-9])AIza[A-Za-z0-9_-]{35}/,                        // Google API key
  /(?<![A-Za-z0-9])gw_[A-Za-z0-9_-]{40,}/,                        // a gateway token of this product
  /-----BEGIN [A-Z ]{0,30}PRIVATE KEY-----/,                      // PEM private key
]

/** True when the text holds a string shaped like a credential. It is a shape check, not proof. */
export function findApiKey(text: string): boolean {
  return KEY_SHAPES.some((shape) => shape.test(text))
}
