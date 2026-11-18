export interface ExecResult { code: number; stdout: string; stderr: string }

/** Everything the commands use from the outside. Tests pass fakes, so no test starts a real program or makes a request. */
export interface Env {
  fetch: typeof fetch
  /** The folder that holds the session file. */
  configDir: string
  openBrowser: (url: string) => void | Promise<void>
  /** Runs a program. Rejects when the program does not exist. */
  exec: (file: string, args: string[]) => Promise<ExecResult>
  /** Data a person or a script asked for: tables, JSON, a token. */
  stdout: (text: string) => void
  /** Messages. */
  stderr: (text: string) => void
  now: () => number
  sleep: (ms: number) => Promise<void>
}
