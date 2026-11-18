// Bundles the gateway into dist/server.js, so the Docker image runs plain JavaScript and not tsx.
import { build } from 'esbuild'

await build({
  entryPoints: ['src/server.ts'],
  outfile: 'dist/server.js',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  sourcemap: true,
  // better-sqlite3 holds a native file (.node). A bundle cannot hold it, so the image installs it next to the bundle.
  external: ['better-sqlite3'],
  // Some bundled packages are CommonJS and call require() for Node's own modules.
  banner: { js: "import { createRequire as __gwCreateRequire } from 'node:module'; const require = __gwCreateRequire(import.meta.url);" },
  logLevel: 'info',
})
