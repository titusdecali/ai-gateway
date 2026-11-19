# Korean UI: how to convert one group of dashboard files

The dashboard (`packages/dashboard`) shows English or Korean. The switch and the lookup already exist in `src/i18n.ts`. Read that file first, then `src/locales/ko/shell.ts` and `src/components/GwShell.vue` as the worked example.

## The job for your group of files

1. In each file of your group, wrap every piece of text a person can see or hear in `t('…')` from `src/i18n.ts` (relative import). That covers template text, `placeholder`, `title`, `aria-label`, `alt`, labels in option lists and table columns, empty and error states, toasts, and sentences built in TypeScript.
2. Add the Korean for every sentence to your own file `src/locales/ko/<your-name>.ts`, in the same shape as `shell.ts` (`export default { 'English sentence': '한국어 문장', … } satisfies Record<string, string>`). Only you write to that file.
3. The English sentence is the key. Keep the English wording exactly as it is today, so the English page does not change.

## Rules

- A sentence with a value in it uses a mark: `t('{n} of {total} calls, newest first', { n, total })`. Never build a sentence by joining translated pieces: Korean word order differs. Rewrite `a + ' ' + b` and template strings as one sentence with marks.
- A counted thing uses `plural(n, 'call')` from `src/format.ts`. For Korean it looks up the key `'{n} calls'` (and `'{n} call'`). If your files use `plural` with a noun that `shell.ts` does not have, add both keys to your own Korean file.
- `t` must run at render time. In `<script setup>`, a constant list of labels (`const TABS = [{ label: 'Rules' }]`) must keep the English text and be wrapped where it is shown (`{{ t(tab.label) }}`), or become a `computed`. A plain `const x = t('…')` at module level is a bug: it never changes when the language does.
- In a template attribute: `:aria-label="t('Close')"`, `:placeholder="t('Search')"`.
- Dates: use `shortDate` / `shortTime` from `src/format.ts`, or `dateTag()` from `src/i18n.ts` in place of a hard-coded `'en-GB'` for dates. Times stay 24-hour. Numbers and money do not change.
- Leave in English: names a person typed (namespaces, labels, people), model and provider ids, tier ids (`fast-smart`), status values from the log (`ok`, `rejected`), error codes, the gateway's own error `message` and `fix` text (it arrives in English), code and shell commands, the product name "AI Gateway".
- Do not add a `<select>` element, an inline handler expression in a template, a new dependency, or an environment variable. Do not change behaviour, layout or styling.
- Do not edit files outside your group. If a shared file needs a change, say so in your report and leave it.

## Korean wording

Plain, polite written Korean as used in Korean business software (합니다/하세요 style for sentences, noun phrases for labels and buttons). Short. No English in brackets after a Korean word. Use these terms everywhere:

| English | Korean |
|---|---|
| namespace | 네임스페이스 |
| actor | 호출자 |
| owner | 소유자 |
| agent | 에이전트 |
| token | 토큰 |
| provider | 제공업체 |
| provider key | 제공업체 키 |
| model | 모델 |
| tier | 티어 |
| call | 호출 |
| spend | 지출 |
| cost | 비용 |
| cap | 한도 |
| alert | 알림 |
| rule | 규칙 |
| fallback | 폴백 |
| error rate | 오류율 |
| failed | 실패 |
| rejected | 거부됨 |
| log | 로그 |
| catalog | 카탈로그 |
| sync | 동기화 |
| report | 리포트 |
| admin / engineer / viewer | 관리자 / 엔지니어 / 뷰어 |
| Save / Cancel / Delete / Retry / Close | 저장 / 취소 / 삭제 / 다시 시도 / 닫기 |

## Checks before you report

Run from `packages/dashboard`:

- `pnpm exec vue-tsc --noEmit -p .` (other helpers edit other files at the same time; fix only errors in your own files and mention any others)
- `pnpm exec vitest run <the test files that cover your files>`: the existing tests assert the English text and must still pass unchanged. If a test fails only because a function now needs the language, fix the code, not the test's expected English.
- Search your files for text you missed: words in templates between `>` and `<`, and `placeholder="`, `title="`, `aria-label="` without a leading colon.

Do not run `pnpm build`. Do not start or stop any server or process. Do not run version-control commands.

## Report

Reply with: the files you changed, how many sentences are in your Korean file, anything you left in English on purpose and why, and any shared file that still needs a change.
