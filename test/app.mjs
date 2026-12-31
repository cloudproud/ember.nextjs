import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'

const next = createRequire(import.meta.url).resolve('next/dist/bin/next')
const env = { ...process.env, NEXT_TELEMETRY_DISABLED: '1' }
delete env.VERCEL
delete env.EMBER_KEY

// Install the packed SDK in a fixture and build it.
export function build(fixture) {
  const cwd = resolve('test', fixture)
  const target = resolve(cwd, 'node_modules/@cloudproud/ember.nextjs')
  mkdirSync(target, { recursive: true })
  const archive = execFileSync('npm', ['pack', '--ignore-scripts', '--silent', '--pack-destination', resolve(cwd, 'node_modules')], { encoding: 'utf8' }).trim()
  execFileSync('tar', ['xzf', resolve(cwd, 'node_modules', archive), '-C', target, '--strip-components=1'])
  // Webpack takes a package with the same version from its cache, also when the SDK was changed.
  rmSync(resolve(cwd, '.next'), { recursive: true, force: true })
  execFileSync(process.execPath, [next, 'build'], { cwd, env, stdio: 'inherit' })
  return cwd
}

/** Starts it; its URL once it listens. */
export async function start(t, cwd, settings) {
  const child = spawn(process.execPath, [next, 'start', '--hostname', '0.0.0.0', '--port', '0'], {
    cwd, stdio: ['ignore', 'pipe', 'inherit'], env: { ...env, EMBER_SERVICE_NAME: 'shop', ...settings },
  })
  t.after(() => { child.kill() })
  let base
  for await (const line of createInterface({ input: child.stdout })) {
    const port = line.match(/Local:.*?:(\d+)/)?.[1]
    if (port) base = `http://127.0.0.1:${port}`
    if (line.includes('Ready in')) break
  }
  assert.ok(base, 'Next.js did not start')
  return base
}
