import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { execFileSync, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdirSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { createRequire } from 'node:module'
import { createInterface } from 'node:readline'

const next = createRequire(import.meta.url).resolve('next/dist/bin/next')
const cwd = resolve('test/fixture')
const env = { ...process.env, NEXT_TELEMETRY_DISABLED: '1' }
delete env.VERCEL
delete env.EMBER_COLLECTOR_URL
delete env.EMBER_COLLECTOR_TOKEN
delete env.TEST_COLLECTOR_TOKEN

test('packed SDK in production Next.js: dynamic route, outgoing fetch and Server Action', { timeout: 90000 }, async t => {
  const target = resolve(cwd, 'node_modules/@cloudproud/ember-nextjs')
  mkdirSync(target, { recursive: true })
  const archive = execFileSync('npm', ['pack', '--ignore-scripts', '--silent'], { encoding: 'utf8' }).trim()
  t.after(() => rmSync(archive, { force: true }))
  execFileSync('tar', ['xzf', archive, '-C', target, '--strip-components=1'])
  execFileSync(process.execPath, [next, 'build'], { cwd, env, stdio: 'inherit' })

  const token = randomBytes(32).toString('hex')
  const spans = []
  let saved
  const received = Promise.withResolvers()
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    if (req.url === '/inventory') {
      if (req.method === 'POST') saved = body
      return res.end('available')
    }
    if (req.url !== '/v1/traces' || req.headers.authorization !== `Bearer ${token}`) return res.writeHead(401).end()
    if (process.env.TEST_COLLECTOR_URL) {
      const accepted = await fetch(process.env.TEST_COLLECTOR_URL, {
        method: 'POST', body, headers: {
          authorization: `Bearer ${process.env.TEST_COLLECTOR_TOKEN}`, 'content-type': 'application/json',
        },
      })
      assert.equal(accepted.status, 200)
      assert.deepEqual(await accepted.json(), {})
    }
    spans.push(...JSON.parse(body).resourceSpans[0].scopeSpans[0].spans)
    res.end('{}')
    if (spans.some(s => s.name === 'action:save')) received.resolve()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const local = `http://127.0.0.1:${server.address().port}`
  const child = spawn(process.execPath, [next, 'start', '--hostname', '0.0.0.0', '--port', '0'], {
    cwd, stdio: ['ignore', 'pipe', 'inherit'], env: {
      ...env, INVENTORY_URL: `${local}/inventory`, EMBER_SERVICE_NAME: 'shop',
      EMBER_COLLECTOR_TOKEN: token, EMBER_COLLECTOR_URL: `${local}/v1/traces`,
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
  const timer = setTimeout(() => received.reject(new Error(`Missing action; saw ${spans.map(s => s.name)}`)), 5000)
  t.after(() => clearTimeout(timer))
  await received.promise
  assert.doesNotMatch(JSON.stringify(spans), /private-value/)
  const root = spans.find(s => s.kind === 2 && s.attributes.some(a => a.key === 'http.route' && a.value.stringValue === '/orders/[id]'))
  assert.ok(root, 'missing dynamic route template')
  assert.ok(spans.some(s => s.traceId === root.traceId && s.kind === 3 && s.attributes.some(a => a.key === 'http.request.method')))
  const action = spans.find(s => s.name === 'action:save')
  assert.ok(spans.some(s => s.traceId === action.traceId && s.kind === 2))
})
