import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export interface Config {
  /** Gateway address, with no trailing slash. */
  url: string
  /** The session value (`gws_...`). Never printed. */
  session: string
  /** When the session ends, in milliseconds since 1970. */
  expiresAt: number
  user: { email?: string; role?: string; [k: string]: unknown } | null
}

const FILE = 'session.json'
// Owner only. The file holds a session value.
const FILE_MODE = 0o600
const DIR_MODE = 0o700

/** `$XDG_CONFIG_HOME/ai-gateway`, or `~/.config/ai-gateway`. On Windows, `%APPDATA%\ai-gateway`. */
export function configDirFor(env: Record<string, string | undefined>, platform: string, home: string): string {
  if (platform === 'win32') return join(env.APPDATA || join(home, 'AppData', 'Roaming'), 'ai-gateway')
  return join(env.XDG_CONFIG_HOME || join(home, '.config'), 'ai-gateway')
}

export function loadConfig(dir: string): Config | null {
  try {
    const v = JSON.parse(readFileSync(join(dir, FILE), 'utf8')) as Partial<Config>
    if (typeof v.url !== 'string' || typeof v.session !== 'string' || typeof v.expiresAt !== 'number') return null
    return { url: v.url, session: v.session, expiresAt: v.expiresAt, user: v.user ?? null }
  } catch {
    return null
  }
}

export function saveConfig(dir: string, cfg: Config): void {
  mkdirSync(dir, { recursive: true, mode: DIR_MODE })
  // mkdir is limited by the umask, and the folder may already exist, so set the mode again.
  chmodSync(dir, DIR_MODE)
  const file = join(dir, FILE)
  writeFileSync(file, JSON.stringify(cfg), { mode: FILE_MODE })
  // writeFile keeps the mode of a file that already exists.
  chmodSync(file, FILE_MODE)
}

export function deleteConfig(dir: string): void {
  rmSync(join(dir, FILE), { force: true })
}
