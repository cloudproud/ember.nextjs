import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsyncLocalStorage } from 'node:async_hooks'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { Worker } from 'node:worker_threads'
import { traceClient } from '@cloudproud/ember.nextjs/action'
import { keepAlive } from '../dist/http.js'
import { install, Span } from '../dist/span.js'
import { edge } from './edge.mjs'

test('concurrent requests keep separate actions, clients, errors and Vercel flushes', { timeout: 10000 }, async t => {
  const platform = await edge(t)
  const upstream = createServer((_, res) => res.writeHead(503).end())
  upstream.listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  t.after(() => upstream.close())
  // Only the service should be instrumented, not the receiver or upstream.
  const service = new Worker(new URL('./service.mjs', import.meta.url), {
    workerData: { key: platform.key, upstream: upstream.address().port },
  })
  t.after(() => service.terminate())
  const [port] = await once(service, 'message')
  const flushed = once(service, 'message')
  const url = `http://127.0.0.1:${port}/private-value?secret=private-value`
  const trace = '1'.repeat(32)
  const parent = '2'.repeat(16)
  const responses = await Promise.all([`00-${trace}-${parent}-01`, `00-${trace}-${'0'.repeat(16)}-01`].map(traceparent =>
    fetch(url, { method: 'POST', headers: { traceparent, cookie: 'private-value' } })))
  for (const response of responses) assert.equal(await response.text(), 'handled')
  assert.deepEqual(await flushed, [{ accepted: 8, dropped: 0, queued: 0 }])
  assert.deepEqual(platform.registrations, ['shop'])
  const roots = platform.spans.filter(s => s.kind === 2)
  assert.equal(roots.length, 2)
  const remote = roots.find(s => s.traceId.toString('hex') === trace)
  assert.equal(remote.parentSpanId.toString('hex'), parent)
  assert.equal(remote.flags, 0x301)
  const local = roots.find(s => s !== remote)
  assert.equal(local.flags, 1)
  assert.equal(local.parentSpanId.length, 0)
  for (const root of roots) {
    // Vercel's launcher connects from the function's own machine: no address rather than a wrong one.
    assert.equal(root.attributes.some(a => a.key === 'client.address'), false)
    const children = platform.spans.filter(s => s.flags === 0x101 && s.traceId.equals(root.traceId) && s.parentSpanId.equals(root.spanId))
    assert.equal(children.length, 2)
    const action = children.find(s => s.status !== 2)
    const error = children.find(s => s.status === 2)
    assert.notEqual(action.nameHash, error.nameHash)
    assert.equal(error.attributes.find(a => a.key === 'http.route').value, '/orders/[id]')
    const client = platform.spans.find(s => s.kind === 3 && s.traceId.equals(root.traceId))
    assert.ok(client.parentSpanId.equals(action.spanId))
    assert.equal(client.status, 2)
    assert.equal(client.attributes.find(a => a.key === 'http.request.method').value, 'GET')
    assert.equal(root.attributes.some(a => a.key === 'http.route'), false)
  }
})

test('work after the response keeps the invocation alive until its own spans are flushed', async t => {
  const platform = Symbol.for('@vercel/request-context')
  const deferred = []
  globalThis[platform] = { get: () => ({ waitUntil(work) { deferred.push(work) } }) }
  t.after(() => { delete globalThis[platform] })
  const queued = []
  const queue = { enqueue(span) { queued.push(span) }, async forceFlush() { return queued.splice(0) } }
  const context = new AsyncLocalStorage()
  install({ queue, context, flushLate: () => keepAlive(queue) })
  const root = new Span('request', 2)
  const query = () => context.run(root, () => traceClient({ db: 'postgresql', operation: 'INSERT' }, async () => {}))
  await query()
  root.finish(queue)
  assert.equal(deferred.length, 0)
  await query()
  assert.equal(deferred.length, 1)
  assert.equal((await deferred[0]).at(-1).parentSpanId, root.spanId)
})
