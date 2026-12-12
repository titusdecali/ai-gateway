// Code that calls this gateway, shown under a new app's access key (setup and Add app).
// 'openai', 'ts' and 'py' are OpenAI-style calls to /v1/chat/completions. They send no X-GW headers:
// a key that allows exactly one app needs none, and the model field takes a model choice name.
// 'curl' is the gateway's own /v1/run envelope ("Gateway format"), with the app and model choice in
// the body. It keeps the id 'curl' because the new access key panel (token-form.ts) shows it for keys
// that allow more than one app.

export type SnippetLang = 'openai' | 'ts' | 'py' | 'curl'

export interface SnippetInput { origin: string; token: string; namespace: string; tier: string }

const PROMPT = 'Say hello in five words.'

export function snippets(lang: SnippetLang, s: SnippetInput): string {
  if (lang === 'openai') {
    return [
      `curl ${s.origin}/v1/chat/completions \\`,
      `  -H "Authorization: Bearer ${s.token}" \\`,
      `  -H "Content-Type: application/json" \\`,
      `  -d '{`,
      `    "model": "${s.tier}",`,
      `    "messages": [{ "role": "user", "content": "${PROMPT}" }]`,
      `  }'`,
    ].join('\n')
  }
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
      `})`,
      ``,
      `const answer = await gateway.chat.completions.create({`,
      `  model: '${s.tier}',`,
      `  messages: [{ role: 'user', content: '${PROMPT}' }],`,
      `})`,
      `console.log(answer.choices[0].message.content)`,
    ].join('\n')
  }
  return [
    `import os`,
    `from openai import OpenAI`,
    ``,
    `gateway = OpenAI(`,
    `    api_key=os.environ["GW_TOKEN"],`,
    `    base_url="${s.origin}/v1",`,
    `)`,
    `answer = gateway.chat.completions.create(`,
    `    model="${s.tier}",`,
    `    messages=[{"role": "user", "content": "${PROMPT}"}],`,
    `)`,
    `print(answer.choices[0].message.content)`,
  ].join('\n')
}
