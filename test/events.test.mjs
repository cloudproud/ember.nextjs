import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsyncLocalStorage } from 'node:async_hooks'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { createServer, request } from 'node:http'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { createGzip } from 'node:zlib'
import { observeHttp } from '../dist/http.js'
import { eventsEnabled } from '../dist/http-event.js'
import { install } from '../dist/span.js'
import { edge } from './edge.mjs'

const items = []
const queue = { enqueue(item) { items.push(structuredClone(item)) }, async forceFlush() {} }
const context = new AsyncLocalStorage()
install({ queue, context })
observeHttp(queue, context, { events: true })
const route = (req, pathname, params) => { req[Symbol.for('NextInternalRequestMeta')] = { match: { definition: { pathname }, params } } }

// Follow the queued item: it is the producer's whole plaintext input.
async function exchange(t, handler, { method = 'GET', path = '/orders/private-value?q=private-value', headers, body = method === 'POST' ? 'private-value' : undefined } = {}) {
  const server = createServer(handler).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  items.length = 0
  const received = await new Promise(resolve => {
    const client = request(`http://127.0.0.1:${server.address().port}${path}`, {
      method, agent: false, headers: { 'x-request-id': 'private-value', cookie: 'private-value', 'x-forwarded-for': '192.0.2.7', ...headers },
    }, response => {
      let size = 0
      response.on('data', chunk => { size += chunk.length }).on('error', () => {}).on('close', () => resolve(size))
    })
    client.on('error', () => resolve(0))
    client.end(body)
  })
  while (!items.some(item => item.kind === 2)) await new Promise(resolve => setTimeout(resolve, 5))
  const events = items.filter(item => item.source)
  assert.ok(events.length <= 1)
  return { event: events[0], root: items.find(item => item.kind === 2), received }
}
const operation = (method, route) => [{ key: 'method', value: method }, { key: 'route', value: route }]
const response = event => Object.fromEntries(event.parts.at(-1).pairs.map(({ key, value }) => [key, value]))
const part = (event, name) => event.parts.find(p => p.name === name)
const pairs = (event, name) => part(event, name)?.pairs.map(({ key, value }) => `${key}=${value}`)

test('an event holds the route, the span, the structure and the response, no value the client sent', async t => {
  const { event, root } = await exchange(t, (req, res) => {
    route(req, '/orders/:id')
    res.write('é')
    res.write('e9', 'hex')
    res.end(Buffer.from('private-value'))
  }, { method: 'POST' })
  const { id, ts, durationUs, ...rest } = event
  assert.match(id, /^[0-9a-f-]{36}$/)
  assert.ok(Math.abs(ts - Date.now()) < 5000)
  assert.deepEqual(rest, {
    traceId: Buffer.from(root.traceId, 'base64').toString('hex'), spanId: Buffer.from(root.spanId, 'base64').toString('hex'),
    traceSampled: true, source: 'http', operation: operation('POST', '/orders/:id'), unmatched: false, fingerprint: [],
    parts: [
      { name: 'query', encoding: 1, pairs: [{ key: 'q', value: 'string' }] },
      { name: 'body', encoding: 0, size: 13 },
      { name: 'response', encoding: 1, origin: 1, pairs: [{ key: 'status', value: '200' }, { key: 'size', value: '16' }] },
    ],
  })
})

test('structure names route parameters and query fields with their types', async t => {
  const answer = (path, template, params, options) => exchange(t, (req, res) => {
    // Next.js rewrites the URL while it handles the request.
    req.url = '/rewritten?rewritten=private-value'
    route(req, template, params)
    res.end()
  }, { path, ...options }).then(({ event }) => event)
  const typed = await answer(
    '/s/42?page=2&page=x&price=-1.5&empty=&on=true&id=8a6e0804-2bd0-4672-b79d-d97027f9071a&filter%5Bname%5D=private-value&token=private-value&bad=%ff%zz',
    '/s/[id]/[...rest]', { id: '42', rest: ['private-value'], unlisted: 'private-value' },
  )
  assert.deepEqual(pairs(typed, 'path'), ['id=number', 'rest=list'])
  assert.deepEqual(pairs(typed, 'query'), [
    'page=number', 'page=string', 'price=number', 'empty=empty', 'on=boolean', 'id=uuid', 'filter[name]=string', 'token=string', 'bad=string',
  ])
  // Names can hold what values do. Next.js's own fields are not the client's.
  const named = await answer(
    '/s?ann%40example.com=1&31612345678=1&k12345=1&a3f1c2d4e5b6a7f8=1&sk-live-Ab3dEf6hIj9kLm2n=1&private+value=1&private-value&=1&_rsc=private-value&nxtPid=private-value&&ok=1',
    '/s/[[...rest]]', {},
  )
  assert.equal(part(named, 'path'), undefined)
  assert.deepEqual(pairs(named, 'query'), [...Array(6).fill('{other}=number'), '{other}=empty', '{other}=number', 'ok=number'])
  assert.deepEqual(pairs(await answer('/s', '/s'), 'query'), [])
})

test('structure is bounded, and a cut query is marked', async t => {
  const answer = path => exchange(t, (req, res) => { route(req, '/s'); res.end() }, { path }).then(({ event }) => part(event, 'query'))
  const full = await answer(`/s?${Array(64).fill('a=1').join('&')}`)
  assert.equal(full.pairs.length, 64)
  assert.equal(full.truncated, undefined)
  const many = await answer(`/s?${Array(65).fill('a=1').join('&')}`)
  assert.equal(many.pairs.length, 64)
  assert.equal(many.truncated, true)
  const long = await answer(`/s?a=1&b=${'x'.repeat(8192)}`)
  assert.deepEqual([long.pairs, long.truncated], [[{ key: 'a', value: 'number' }], true])
})

test('the body has the declared format and size and stays readable for the service', async t => {
  const answer = async (type, body, headers) => {
    let read = ''
    const { event } = await exchange(t, async (req, res) => {
      route(req, '/s')
      for await (const chunk of req) read += chunk
      res.end()
    }, { method: 'POST', body, headers: { 'content-type': type, ...headers } })
    assert.equal(read, body)
    const found = part(event, 'body')
    return found && [found.encoding, found.size]
  }
  assert.deepEqual(await answer('application/problem+json; charset=utf-8', '{"a":"private-value"}'), [2, 21])
  assert.deepEqual(await answer('application/x-www-form-urlencoded', 'a=private-value'), [3, 15])
  assert.deepEqual(await answer('multipart/form-data; boundary=private-value', '--private-value--'), [4, 17])
  assert.deepEqual(await answer('text/plain', 'private-value'), [0, 13])
  assert.equal(await answer('application/json', '{}', { 'transfer-encoding': 'chunked' }), undefined)
  const { event } = await exchange(t, (req, res) => { route(req, '/s'); res.end() })
  assert.deepEqual(part(event, 'body'), { name: 'body', encoding: 0, size: 0 })
})

test('size is the body as sent: after compression, and none for HEAD', async t => {
  const compressed = await exchange(t, (req, res) => {
    route(req, '/orders')
    const gzip = createGzip()
    gzip.pipe(res)
    gzip.end('x'.repeat(100_000))
  })
  assert.ok(compressed.received > 0 && compressed.received < 1000)
  assert.equal(response(compressed.event).size, String(compressed.received))
  const head = await exchange(t, (req, res) => { route(req, '/orders'); res.end('body') }, { method: 'HEAD' })
  assert.deepEqual(response(head.event), { status: '200', size: '0' })
})

test('an unmatched request is named by its path; a matched 404 is ordinary; an unknown route is silent', async t => {
  const answer = (status, template) => exchange(t, (req, res) => {
    if (template) route(req, template)
    res.writeHead(status).end()
  })
  const seen = []
  for (const args of [[404], [405], [404, '/orders/:id'], [405, '/orders/:id'], [200], [500]]) {
    const { event } = await answer(...args)
    seen.push(event && [event.operation, event.unmatched, response(event).status])
    if (event) assert.equal(event.parts.length, event.unmatched ? 1 : 3)
  }
  assert.deepEqual(seen, [
    [operation('GET', '/orders/private-value'), true, '404'], [operation('GET', '/orders/private-value'), true, '405'],
    [operation('GET', '/orders/:id'), false, '404'], [operation('GET', '/orders/:id'), true, '405'], undefined, undefined,
  ])
})

test('a request aborted before its response has no event; one cut short counts what was written', async t => {
  assert.equal((await exchange(t, (req, _res) => { route(req, '/orders'); req.socket.destroy() })).event, undefined)
  const cut = await exchange(t, (req, res) => {
    route(req, '/orders')
    res.write('part', () => res.destroy())
  })
  assert.deepEqual(response(cut.event), { status: '200', size: '4' })
})

test('the http option beats EMBER_HTTP_EVENTS, which beats the default', t => {
  const before = process.env.EMBER_HTTP_EVENTS
  t.after(() => { if (before === undefined) delete process.env.EMBER_HTTP_EVENTS; else process.env.EMBER_HTTP_EVENTS = before })
  delete process.env.EMBER_HTTP_EVENTS
  assert.deepEqual([undefined, true, false].map(eventsEnabled), [true, true, false])
  for (const [value, expected] of [
    ['', true], [' ', true], ['1', true], ['true', true], ['TRUE', true],
    ['0', false], ['false', false], ['off', false], ['no', false], ['disabled', false],
  ]) {
    process.env.EMBER_HTTP_EVENTS = value
    assert.deepEqual([undefined, true, false].map(eventsEnabled), [expected, true, false], JSON.stringify(value))
  }
})

test('events reach the platform by default, and none do after an opt-out', async t => {
  for (const [options, variable, expected] of [[{}, undefined, 1], [{}, '0', 0], [{ http: true }, '0', 1], [{ http: false }, '1', 0]]) {
    const platform = await edge(t)
    const { stdout } = await promisify(execFile)(process.execPath, [
      '--no-warnings', fileURLToPath(new URL('./events-service.mjs', import.meta.url)), JSON.stringify(options),
    ], { env: { ...process.env, EMBER_KEY: platform.key, EMBER_SERVICE_NAME: 'shop', EMBER_HTTP_EVENTS: variable }, timeout: 10000 })
    assert.deepEqual(JSON.parse(stdout), { accepted: 1 + expected, dropped: 0, queued: 0 })
    assert.equal(platform.spans.length, 1)
    assert.deepEqual(platform.events.map(e => [e.source, e.operation, e.unmatched]), Array(expected).fill(['http', operation('GET', '/missing'), true]))
    for (const event of platform.events) assert.equal(event.spanId, platform.spans[0].spanId.toString('hex'))
  }
})
