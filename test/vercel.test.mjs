import { test } from 'node:test'
import assert from 'node:assert/strict'
import { context, SpanKind, trace } from '@opentelemetry/api'
import { getStats, onRequestError, register } from '@cloudproud/ember-nextjs'
import { traceAction } from '@cloudproud/ember-nextjs/action'
import { edge } from './edge.mjs'

test('Vercel waitUntil covers enrollment and signed delivery of action and error spans', async t => {
  const platform = await edge(t)
  process.env.EMBER_KEY = platform.key
  delete process.env.EMBER_SERVICE_NAME
  delete process.env.OTEL_SERVICE_NAME
  process.env.VERCEL = '1'
  process.env.VERCEL_PROJECT_NAME = 'shop'
  const deferred = []
  const key = Symbol.for('@vercel/request-context')
  globalThis[key] = { get: () => ({ headers: {}, waitUntil(work) { deferred.push(work) } }) }
  t.after(() => { delete globalThis[key] })
  register()
  register()
  const parent = { traceId: '1'.repeat(32), spanId: '2'.repeat(16), isRemote: true, traceFlags: 1 }
  const remote = trace.setSpanContext(context.active(), parent)
  await trace.getTracer('next.js').startActiveSpan('POST /private-value', {
    kind: SpanKind.SERVER, attributes: { 'next.route': '/orders/[id]', 'http.method': 'POST' },
  }, remote, async root => {
    const failure = new Error('private-value')
    await assert.rejects(traceAction('save', async () => { throw failure }), e => e === failure)
    onRequestError(failure, { headers: { cookie: 'private-value' } }, { routeType: 'action' })
    root.end()
  })
  assert.equal(deferred.length, 1)
  await deferred[0]()
  assert.deepEqual(platform.registrations, ['shop'])
  assert.deepEqual(getStats(), { accepted: 3, dropped: 0, queued: 0 })
  const root = platform.spans.find(s => s.kind === 2)
  assert.equal(root.parentSpanId.toString('hex'), parent.spanId)
  assert.equal(root.flags, 0x301)
  assert.equal(root.attributes.find(a => a.key === 'http.route').value, '/orders/[id]')
  const children = platform.spans.filter(s => s.parentSpanId.equals(root.spanId) && s.flags === 0x101)
  assert.equal(children.length, 2)
  assert.notEqual(children[0].nameHash, children[1].nameHash)
  assert.equal(children[1].status, 2)
})
