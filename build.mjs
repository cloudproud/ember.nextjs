import { build } from 'esbuild-wasm'
import { rmSync } from 'node:fs'
import pkg from './package.json' with { type: 'json' }

// Discard chunks from earlier SDK versions before creating the package.
rmSync('dist', { recursive: true, force: true })

// The private Node SDK is needed only by maintainers. Ship plain ESM with
// the shared runtime embedded, even when Next traces entrypoints separately.
await build({
  entryPoints: ['src/index.ts', 'src/action.ts'], outdir: 'dist', bundle: true,
  platform: 'node', target: 'node22', format: 'esm', splitting: true,
  define: { SDK_VERSION: JSON.stringify(pkg.version) },
})
