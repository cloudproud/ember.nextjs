import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { execFileSync, spawn } from 'node:child_process'
import { edge } from './edge.mjs'
import { checkEvents } from './standard.mjs'
import { mkdirSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { createRequire } from 'node:module'
import { createInterface } from 'node:readline'

const next = createRequire(import.meta.url).resolve('next/dist/bin/next')
const env = { ...process.env, NEXT_TELEMETRY_DISABLED: '1' }
delete env.VERCEL
delete env.EMBER_KEY

function databases(t) {
  const password = randomBytes(18).toString('hex')
  const compose = (...args) => execFileSync('docker', [
    'compose', '-p', `ember-next-${process.pid}`, '-f', 'test/databases.yml', ...args,
  ], { encoding: 'utf8', env: { ...process.env, DB_PASSWORD: password }, stdio: ['ignore', 'pipe', 'pipe'] })
  t.after(() => compose('down', '-v', '--timeout', '1'))
  compose('up', '-d', '--wait', '--wait-timeout', '65')
  const port = (service, internal) => Number(compose('port', service, internal).trim().split(':').at(-1))
  return {
    TEST_PG: `postgres://postgres:${password}@127.0.0.1:${port('postgres', '5432')}/postgres`,
    TEST_MYSQL: `mysql://root:${password}@127.0.0.1:${port('mysql', '3306')}/mysql`,
    TEST_MONGO: `mongodb://ember:${password}@127.0.0.1:${port('mongo', '27017')}/admin`,
    TEST_REDIS: `redis://:${password}@127.0.0.1:${port('redis', '6379')}`,
  }
}

// Install the packed SDK in a fixture and build it.
function build(t, fixture) {
  const cwd = resolve('test', fixture)
  const target = resolve(cwd, 'node_modules/@cloudproud/ember.nextjs')
  mkdirSync(target, { recursive: true })
  const archive = execFileSync('npm', ['pack', '--ignore-scripts', '--silent'], { encoding: 'utf8' }).trim()
  t.after(() => rmSync(archive, { force: true }))
  execFileSync('tar', ['xzf', archive, '-C', target, '--strip-components=1'])
  execFileSync(process.execPath, [next, 'build'], { cwd, env, stdio: 'inherit' })
  return cwd
}

async function start(t, cwd, settings) {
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

test('packed Next.js: automatic form and fetch actions, databases and HTTP calls', { timeout: 240000 }, async t => {
  const cwd = build(t, 'fixture')
  let saved
  const received = Promise.withResolvers()
  const post = s => s.kind === 2 && s.attributes.some(a => a.key === 'http.request.method' && a.value === 'POST')
  const { key, spans, events, callers, traits, opened, openedEvents, sentEvents, registrations } = await edge(t, { onBatch: batch => {
    // A span can leave one batch before its event.
    if (batch.filter(post).length === 4 && batch.filter(s => s.kind === 2).length === events.length) received.resolve()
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
  const base = await start(t, cwd, { ...databases(t), INVENTORY_URL: `${local}/inventory`, EMBER_KEY: key })
  const response = await fetch(`${base}/orders/private-value?secret=private-value&page=2`, { headers: { 'x-forwarded-for': '203.0.113.66' } })
  assert.deepEqual(await response.json(), { id: 'private-value', stock: 'available' })
  for (const [path, status] of [
    ['/legacy/private-value', 200], ['/legacy/gone', 404], ['/legacy/broken', 500], ['/missing?q=private-value', 404], ['/receipts', 200],
  ]) {
    // Next.js would compress even the short receipt.
    const reply = await fetch(base + path, { headers: { 'accept-encoding': 'identity' } })
    await reply.text()
    assert.equal(reply.status, status)
  }
  const page = await (await fetch(base)).text()
  const [id, lookup, fail] = Array.from(page.matchAll(/name="(\$ACTION_ID_[^"]+)"/g), match => match[1])
  assert.ok(id && lookup && fail, 'missing action form fields')
  const form = new FormData()
  form.set(id, '')
  form.set('order', 'private-value')
  const result = await fetch(base, { method: 'POST', headers: { origin: base }, body: form })
  assert.equal(result.status, 200)
  assert.equal(saved, 'private-value')
  const invoke = field => fetch(base, {
    method: 'POST', headers: { origin: base, 'next-action': field.slice('$ACTION_ID_'.length), accept: 'text/x-component' },
    body: '[]',
  })
  const flight = await invoke(lookup)
  assert.equal(flight.status, 200)
  assert.match(await flight.text(), /looked up/)
  const ordinary = new FormData()
  ordinary.set('order', 'private-value')
  const plain = await fetch(`${base}/orders/private-value`, { method: 'POST', body: ordinary })
  assert.equal(plain.status, 405)
  const failure = await invoke(fail)
  assert.equal(failure.status, 500)
  await failure.text()
  const timer = setTimeout(() => received.reject(new Error(`Missing action or event; received ${spans.length} spans and ${events.length} events`)), 8000)
  t.after(() => clearTimeout(timer))
  await received.promise
  assert.deepEqual(registrations, ['shop'])
  const root = spans.find(s => s.kind === 2 && s.attributes.some(a => a.key === 'http.route' && a.value === '/orders/[id]'))
  assert.ok(root, 'missing dynamic route template')
  assert.ok(spans.some(s => s.traceId.equals(root.traceId) && s.kind === 3 && s.attributes.some(a => a.key === 'http.request.method')))
  // An error or not-found page keeps the route that led to it; an unmatched path has none.
  const routes = spans.filter(s => s.kind === 2).map(s => s.attributes.find(a => a.key === 'http.route')?.value)
  assert.equal(routes.filter(route => route === '/legacy/[id]').length, 3)
  assert.equal(routes.filter(route => route === undefined).length, 1)
  assert.ok(!routes.includes('/_error') && !routes.includes('/_not-found'))
  // Each event names its server span and that span's route, or the path when none matched.
  const operation = e => e.operation.map(({ key, value }) => `${key}=${value}`).join(' ')
  const legacy = events.filter(e => operation(e) === 'method=GET route=/legacy/[id]')
  assert.deepEqual(legacy.map(e => [e.outcome, e.unmatched]), [['200', false], ['404', false], ['500', false]])
  assert.deepEqual(events.filter(e => e.unmatched).map(e => [operation(e), e.outcome]).sort(), [['method=GET route=/missing', '404'], ['method=POST route=/orders/[id]', '405']])
  const sent = events.find(e => operation(e) === 'method=GET route=/receipts')
  assert.equal(sent.local.fields.find(f => f.key === 'response.size').raw, String('"sent"'.length))
  // What a real application sent, opened: every event follows the operation standard.
  checkEvents(t, sentEvents)
  // One event per server span, in its trace.
  assert.equal(new Set(events.map(e => e.spanId)).size, events.length)
  assert.equal(events.length, spans.filter(s => s.kind === 2).length)
  for (const event of events) assert.ok(spans.some(s => s.kind === 2 && s.spanId.toString('hex') === event.spanId && s.traceId.toString('hex') === event.traceId))
  // Next.js exposes the socket: every request names its peer, whatever its headers claim.
  assert.ok(callers.every(caller => caller && caller === callers[0]))
  assert.ok(spans.filter(s => s.kind === 2).every(s => s.attributes.find(a => a.key === 'client.address')?.hash))
  for (const evidence of openedEvents) assert.match(evidence, /127\.0\.0\.1/)
  for (const evidence of [...opened, ...openedEvents]) assert.doesNotMatch(evidence, /203\.0\.113\.66/)
  // The headers stay readable in the order received, although Next.js changes them.
  for (const pairs of traits) assert.deepEqual(pairs.map(pair => pair.key), ['http.headers', 'http.user_agent'])
  for (const evidence of openedEvents) assert.match(evidence, /http\.headers\x12.host,connection,/)
  // The structure holds types where the client sent values; evidence() already refuses the values themselves.
  const structure = event => event.local.fields.map(f => f.key).filter(key => /^(path|query)\./.test(key))
  const orders = events.findIndex(e => operation(e) === 'method=GET route=/orders/[id]')
  assert.deepEqual(structure(events[orders]), ['path.id', 'query.secret', 'query.page'])
  assert.match(openedEvents[orders], /id\x12\x06string.*secret\x12.\[redacted\].*page\x12\x06number/s)
  for (const event of legacy) assert.deepEqual(structure(event), ['path.id'])
  const submitted = events.find(e => operation(e) === 'method=POST route=/')
  assert.ok(Number(submitted.local.fields.find(f => f.key === 'body#size').raw) > 0)
  const receipt = spans.find(s => s.kind === 2 && s.attributes.some(a => a.value === '/receipts'))
  assert.ok(spans.some(s => s.kind === 3 && s.parentSpanId.equals(receipt.spanId)), 'missing work after the response')
  const [saveRoot, lookupRoot, plainRoot, failedRoot] = spans.filter(post)
  const children = parent => spans.filter(s => s.flags === 0x101 && s.traceId.equals(parent.traceId) && s.parentSpanId.equals(parent.spanId))
  const [save] = children(saveRoot)
  const [lookupAction] = children(lookupRoot)
  assert.equal(save?.kind, 1)
  assert.equal(lookupAction?.kind, 1)
  assert.notEqual(save.nameHash, lookupAction.nameHash)
  assert.equal(children(plainRoot).length, 0)
  assert.ok(children(failedRoot).some(s => s.kind === 1 && s.status === 2))
  const field = (span, key) => span.attributes.find(a => a.key === key)
  const clients = parent => children(parent).map(s => {
    assert.equal(s.kind, 3)
    assert.equal(s.status, 0)
    const db = field(s, 'db.system.name')?.value
    if (!db) return field(s, 'http.request.method')?.value
    if (db === 'postgresql' || db === 'mysql') {
      const template = field(s, 'db.query.template')
      assert.ok(template?.hash && !template.value)
      const count = field(s, 'db.response.returned_rows')
      assert.ok(count?.hash && !count.value, db)
      assert.ok(field(s, 'db.namespace')?.hash, db)
    }
    return `${db}:${field(s, 'db.operation.name')?.value}`
  }).sort()
  assert.deepEqual(clients(save), ['POST', 'postgresql:SELECT'])
  assert.deepEqual(clients(lookupAction), ['mongodb:FIND', 'mysql:SELECT', 'postgresql:SELECT', 'redis:GET'])
})

test('an unmatched request keeps the path its client asked for through basePath, locales and rewrites', { timeout: 120000 }, async t => {
  const cwd = build(t, 'fixture-paths')
  const { key, events } = await edge(t)
  const base = await start(t, cwd, { EMBER_KEY: key })
  const paths = ['/none', '/shop/none', '/shop/nl/none', '/shop/moved', '/shop/rewritten', '/shop/caf%C3%A9', '/shop/_next/data/old/none.json', '/shop/a.rsc']
  for (const path of paths) {
    const reply = await fetch(`${base}${path}?q=private-value`)
    await reply.text()
    assert.equal(reply.status, 404, path)
  }
  for (let i = 0; events.length < paths.length && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 50))
  assert.deepEqual(events.map(e => [e.operation[1].value, e.unmatched]), paths.map(path => [decodeURIComponent(path), true]))
})
