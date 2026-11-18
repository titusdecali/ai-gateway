import { LOGIN_HELP, LOGOUT_HELP, WHOAMI_HELP, login, logout, whoami } from './commands/login.ts'
import { MODELS_HELP, TIERS_HELP, models, tiers } from './commands/discovery.ts'
import { TOKEN_HELP, token } from './commands/token.ts'
import { USAGE_HELP, USAGE_IMPORT_HELP, usageImport } from './commands/usage.ts'
import type { Env } from './env.ts'
import { CliError, UsageError } from './http.ts'

const TOP_HELP = `Usage: gw <command> [options]

Commands:
  login    Sign in to a gateway with a code you approve in the browser.
  logout   Delete the saved session on this machine.
  whoami   Show who you are signed in as.
  token    Make a gateway token and print it.
  models   List the models you can use.
  tiers    Show each tier and the model it routes to.
  usage    Send local coding agent usage to the gateway.

Run \`gw <command> --help\` for the options of a command.
`

type Command = { help: string; run: (argv: string[], env: Env) => Promise<void> }
const COMMANDS: Record<string, Command> = {
  login: { help: LOGIN_HELP, run: login },
  logout: { help: LOGOUT_HELP, run: logout },
  whoami: { help: WHOAMI_HELP, run: whoami },
  token: { help: TOKEN_HELP, run: token },
  models: { help: MODELS_HELP, run: models },
  tiers: { help: TIERS_HELP, run: tiers },
}

/** Runs one command line. Returns the exit code: 0 done, 1 failed, 2 wrong command line. */
export async function run(argv: string[], env: Env): Promise<number> {
  const [name, ...rest] = argv
  let shown = 'gw'
  try {
    const wantsHelp = rest.includes('--help') || rest.includes('-h')
    if (name === undefined) { env.stderr(TOP_HELP); return 2 }
    if (name === '--help' || name === '-h' || name === 'help') { env.stdout(TOP_HELP); return 0 }
    shown = `gw ${name}`
    if (name === 'usage') {
      const sub = rest[0]
      if (sub === 'import') {
        shown = 'gw usage import'
        if (wantsHelp) { env.stdout(USAGE_IMPORT_HELP); return 0 }
        await usageImport(rest.slice(1), env)
        return 0
      }
      if (sub === undefined || wantsHelp) { env.stdout(USAGE_HELP); return sub === undefined ? 2 : 0 }
      throw new UsageError(`"gw usage ${sub}" is not a command.`, 'Run `gw usage --help`.')
    }
    const cmd = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined
    if (!cmd) throw new UsageError(`"${name}" is not a command.`, 'Run `gw --help` to see the commands.')
    if (wantsHelp) { env.stdout(cmd.help); return 0 }
    await cmd.run(rest, env)
    return 0
  } catch (e) {
    if (e instanceof CliError) {
      env.stderr(`Error: ${e.message}\n${e.fix ? `${e.fix}\n` : ''}`)
      return e.exitCode
    }
    // Wrong or unknown options from util.parseArgs.
    if (e instanceof Error && 'code' in e && String(e.code).startsWith('ERR_PARSE_ARGS')) {
      env.stderr(`Error: ${e.message.split('\n')[0]}\nRun \`${shown} --help\`.\n`)
      return 2
    }
    env.stderr(`Error: ${e instanceof Error ? `${e.name}: ${e.message}` : 'something failed'}\n`)
    return 1
  }
}
