// Code that calls this gateway, shown in the setup wizard's last step.
// curl uses the native /v1/run envelope with the token in place, so it runs as pasted.
// TypeScript and Python use the OpenAI-compatible endpoint and read the token from GW_TOKEN.

export type SnippetLang = 'curl' | 'ts' | 'py'

export interface SnippetInput { origin: string; token: string; namespace: string; tier: string }

const PROMPT = 'Say hello in five words.'

export function snippets(lang: SnippetLang, s: SnippetInput): string {
  if (lang === 'curl') {
    return [
      `curl ${s.origin}/v1/run \\`,
      `  -H "Authorization: Bearer ${s.token}" \\`,
      `  -H "Content-Type: application/json" \\`,
      `  -d '{`,
      `    "envelope_version": "1",`,
      `    "namespace": "${s.namespace}",`,
      `    "tier": "${s.tier}",`,
      `    "request_id": "'"$(uuidgen)"'",`,
      `    "input": { "messages": [{ "role": "user", "content": "${PROMPT}" }] }`,
      `  }'`,
    ].join('\n')
  }
  if (lang === 'ts') {
    return [
      `import OpenAI from 'openai'`,
      ``,
      `const gateway = new OpenAI({`,
      `  apiKey: process.env.GW_TOKEN,`,
      `  baseURL: '${s.origin}/v1',`,
      `  defaultHeaders: { 'X-GW-Namespace': '${s.namespace}', 'X-GW-Tier': '${s.tier}' },`,
      `})`,
      ``,
      `const answer = await gateway.chat.completions.create(`,
      `  { model: '${s.tier}', messages: [{ role: 'user', content: '${PROMPT}' }] },`,
      `  { headers: { 'X-GW-Request-Id': crypto.randomUUID() } },`,
      `)`,
      `console.log(answer.choices[0].message.content)`,
    ].join('\n')
  }
  return [
    `import os, uuid`,
    `from openai import OpenAI`,
    ``,
    `gateway = OpenAI(`,
    `    api_key=os.environ["GW_TOKEN"],`,
    `    base_url="${s.origin}/v1",`,
    `    default_headers={"X-GW-Namespace": "${s.namespace}", "X-GW-Tier": "${s.tier}"},`,
    `)`,
    `answer = gateway.chat.completions.create(`,
    `    model="${s.tier}",`,
    `    messages=[{"role": "user", "content": "${PROMPT}"}],`,
    `    extra_headers={"X-GW-Request-Id": str(uuid.uuid4())},`,
    `)`,
    `print(answer.choices[0].message.content)`,
  ].join('\n')
}
