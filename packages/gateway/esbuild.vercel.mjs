// Bundles the Vercel function into ../../deploy/api/index.js and copies the built dashboard next to it.
// Run `pnpm --filter @ai-gateway/dashboard build` first.
import { cpSync, existsSync, rmSync, writeFileSync } from 'node:fs'
import { build } from 'esbuild'

const deploy = new URL('../../deploy/', import.meta.url)
const dashboardDist = new URL('../dashboard/dist/', import.meta.url)

// better-sqlite3 is a native file and is not used on Vercel (a sqlite: DATABASE_URL is refused at start).
// The server code still imports it, so the bundle gets an empty stand-in that fails if it is ever called.
const withoutSqlite = {
  name: 'without-sqlite',
  setup(b) {
    b.onResolve({ filter: /^better-sqlite3$/ }, () => ({ path: 'better-sqlite3', namespace: 'without-sqlite' }))
    b.onLoad({ filter: /.*/, namespace: 'without-sqlite' }, () => ({
      contents: "module.exports = function Database() { throw new Error('SQLite is not available on Vercel. Use Postgres.') }",
      loader: 'js',
    }))
  },
}

await build({
  entryPoints: ['src/vercel.ts'],
  outfile: new URL('api/index.js', deploy).pathname,
  bundle: true,
  platform: 'node',
  // CommonJS, so Vercel runs the file without a package.json that says "type": "module".
  format: 'cjs',
  target: 'node22',
  plugins: [withoutSqlite],
  logLevel: 'info',
})

// The repository root says "type": "module". This file next to the bundle says it is CommonJS.
writeFileSync(new URL('api/package.json', deploy), '{"type":"commonjs"}\n')

const target = new URL('dashboard/', deploy)
rmSync(target, { recursive: true, force: true })
if (existsSync(dashboardDist)) cpSync(dashboardDist, target, { recursive: true })
else console.warn('The dashboard is not built. /admin will answer a "not built" page.')
