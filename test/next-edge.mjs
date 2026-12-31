import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { edge } from './edge.mjs'

const next = createRequire(import.meta.url).resolve('next/dist/bin/next')

test('packed Next.js: Edge middleware and routes keep working, and Node.js requests are still traced', { timeout: 120000 }, async t => {
  const cwd = resolve('test/fixture-edge')
  const target = resolve(cwd, 'node_modules/@cloudproud/ember.nextjs')
  mkdirSync(target, { recursive: true })
  const archive = execFileSync('npm', ['pack', '--ignore-scripts', '--silent', '--pack-destination', resolve(cwd, 'node_modules')], { encoding: 'utf8' }).trim()
  execFileSync('tar', ['xzf', resolve(cwd, 'node_modules', archive), '-C', target, '--strip-components=1'])
  const platform = await edge(t)
  const env = { ...process.env, NEXT_TELEMETRY_DISABLED: '1', EMBER_KEY: platform.key, EMBER_SERVICE_NAME: 'shop' }
  delete env.VERCEL
  // Webpack takes a package with the same version from its cache, also when the SDK was changed.
  rmSync(resolve(cwd, '.next'), { recursive: true, force: true })
  execFileSync(process.execPath, [next, 'build'], { cwd, env, stdio: 'inherit' })
  const child = spawn(process.execPath, [next, 'start', '--port', '0'], { cwd, env, stdio: ['ignore', 'pipe', 'inherit'] })
  t.after(() => { child.kill() })
  let base
  for await (const line of createInterface({ input: child.stdout })) {
    const port = line.match(/Local:.*?:(\d+)/)?.[1]
    if (port) base = `http://127.0.0.1:${port}`
    if (line.includes('Ready in')) break
  }
  assert.ok(base, 'Next.js did not start')
  for (const [path, status] of [['/', 200], ['/edge', 200], ['/edge?fail', 500]]) {
    const response = await fetch(base + path)
    await response.text()
    assert.deepEqual([path, response.status], [path, status])
    if (status === 200) assert.equal(response.headers.get('x-middleware'), 'action,client,job')
  }
  const route = span => span.kind === 2 && span.attributes.find(a => a.key === 'http.route')?.value
  for (let i = 0; !platform.spans.some(span => route(span) === '/') && i < 100; i++) await new Promise(done => setTimeout(done, 50))
  assert.ok(platform.spans.some(span => route(span) === '/'), 'missing the Node.js request')
})
