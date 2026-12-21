import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { execFileSync, spawn } from 'node:child_process'
import { edge } from './edge.mjs'
import { mkdirSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { createRequire } from 'node:module'
import { createInterface } from 'node:readline'

const next = createRequire(import.meta.url).resolve('next/dist/bin/next')
const cwd = resolve('test/fixture')
const env = { ...process.env, NEXT_TELEMETRY_DISABLED: '1' }
delete env.VERCEL
delete env.EMBER_KEY

test('packed SDK in production Next.js: dynamic route, outgoing fetch and Server Action', { timeout: 90000 }, async t => {
  const target = resolve(cwd, 'node_modules/@cloudproud/ember-nextjs')
  mkdirSync(target, { recursive: true })
  const archive = execFileSync('npm', ['pack', '--ignore-scripts', '--silent'], { encoding: 'utf8' }).trim()
  t.after(() => rmSync(archive, { force: true }))
  execFileSync('tar', ['xzf', archive, '-C', target, '--strip-components=1'])
  execFileSync(process.execPath, [next, 'build'], { cwd, env, stdio: 'inherit' })

  let saved
  const received = Promise.withResolvers()
  const post = s => s.kind === 2 && s.attributes.some(a => a.key === 'http.request.method' && a.value === 'POST')
  const { key, spans, registrations } = await edge(t, { onBatch: batch => {
    if (batch.some(post)) received.resolve()
  } })
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    if (req.method === 'POST') saved = body
    res.end('available')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const local = `http://127.0.0.1:${server.address().port}`
  const child = spawn(process.execPath, [next, 'start', '--hostname', '0.0.0.0', '--port', '0'], {
    cwd, stdio: ['ignore', 'pipe', 'inherit'], env: {
      ...env, INVENTORY_URL: `${local}/inventory`, EMBER_SERVICE_NAME: 'shop',
      EMBER_KEY: key,
    },
  })
  t.after(() => { child.kill() })
  const lines = createInterface({ input: child.stdout })
  let base
  for await (const line of lines) {
    const port = line.match(/Local:.*?:(\d+)/)?.[1]
    if (port) base = `http://127.0.0.1:${port}`
    if (line.includes('Ready in')) break
  }
  assert.ok(base, 'Next.js did not start')
  const response = await fetch(`${base}/orders/private-value?secret=private-value`)
  assert.deepEqual(await response.json(), { id: 'private-value', stock: 'available' })
  const page = await (await fetch(base)).text()
  const id = page.match(/name="(\$ACTION_ID_[^"]+)"/)?.[1]
  assert.ok(id, 'missing action form field')
  const form = new FormData()
  form.set(id, '')
  form.set('order', 'private-value')
  const result = await fetch(base, { method: 'POST', headers: { origin: base }, body: form })
  assert.equal(result.status, 200)
  assert.equal(saved, 'private-value')
  const timer = setTimeout(() => received.reject(new Error(`Missing action; received ${spans.length} spans`)), 8000)
  t.after(() => clearTimeout(timer))
  await received.promise
  assert.deepEqual(registrations, ['shop'])
  const root = spans.find(s => s.kind === 2 && s.attributes.some(a => a.key === 'http.route' && a.value === '/orders/[id]'))
  assert.ok(root, 'missing dynamic route template')
  assert.ok(spans.some(s => s.traceId.equals(root.traceId) && s.kind === 3 && s.attributes.some(a => a.key === 'http.request.method')))
  const action = spans.find(post)
  const outbound = spans.find(s => s.traceId.equals(action.traceId) && s.kind === 3)
  assert.ok(spans.some(s => s.kind === 1 && s.spanId.equals(outbound.parentSpanId) && s.nameHash))
})
