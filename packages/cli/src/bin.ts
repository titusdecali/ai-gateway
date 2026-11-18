#!/usr/bin/env node
import { execFile, spawn } from 'node:child_process'
import { homedir } from 'node:os'
import { configDirFor } from './config.ts'
import type { Env } from './env.ts'
import { run } from './main.ts'

function openBrowser(url: string): void {
  const [file, args]: [string, string[]] =
    process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', url.replaceAll('&', '^&')]]
    : ['xdg-open', [url]]
  const child = spawn(file, args, { detached: true, stdio: 'ignore' })
  // No browser program is not an error here. The address is already printed.
  child.on('error', () => {})
  child.unref()
}

const env: Env = {
  fetch: globalThis.fetch,
  configDir: configDirFor(process.env, process.platform, homedir()),
  openBrowser,
  exec: (file, args) => new Promise((resolve, reject) => {
    // On Windows, bunx, pnpm, and npx are .cmd files, which need a shell.
    execFile(file, args, { maxBuffer: 64 * 1024 * 1024, shell: process.platform === 'win32' }, (error, stdout, stderr) => {
      if (error && (error as NodeJS.ErrnoException).code === 'ENOENT') return reject(error)
      const code = error ? (typeof (error as NodeJS.ErrnoException).code === 'number' ? ((error as NodeJS.ErrnoException).code as unknown as number) : 1) : 0
      resolve({ code, stdout, stderr })
    })
  }),
  stdout: (t) => { process.stdout.write(t) },
  stderr: (t) => { process.stderr.write(t) },
  now: () => Date.now(),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
}

process.exitCode = await run(process.argv.slice(2), env)
