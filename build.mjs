import { build } from 'esbuild-wasm'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import pkg from './package.json' with { type: 'json' }

// A self-contained worker survives Next.js bundling and Vercel file tracing.
// This source is entirely static. Configuration and spans travel via structured clone.
const result = await build({
  entryPoints: ['src/worker/main.ts'], bundle: true, write: false, minify: true,
  platform: 'node', target: 'node22', format: 'cjs', loader: { '.wasm': 'binary' },
  define: { SDK_VERSION: JSON.stringify(pkg.version) },
})
writeFileSync('dist/worker-source.js', `export default ${JSON.stringify(result.outputFiles[0].text)}\n`)
writeFileSync('dist/sql-source.js', `export default '${readFileSync('src/sql.wasm').toString('base64')}'\n`)
rmSync('dist/worker', { recursive: true, force: true })
