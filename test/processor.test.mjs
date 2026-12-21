import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SpanKind } from '@opentelemetry/api'
import { BasicTracerProvider } from '@opentelemetry/sdk-trace-base'
import { createEmberProcessor } from '@cloudproud/ember-nextjs'
import { edge } from './edge.mjs'

process.env.EMBER_SERVICE_NAME = 'shop'
delete process.env.EMBER_KEY

test('missing or invalid credentials never block startup or reach diagnostics', t => {
  const logs = []
  t.mock.method(console, 'warn', (...args) => logs.push(args.join(' ')))
  assert.equal(createEmberProcessor(), undefined)
  process.env.EMBER_KEY = 'emberkey1_private-value'
  assert.equal(createEmberProcessor(), undefined)
  assert.equal(logs.length, 1)
  assert.doesNotMatch(logs[0], /private-value/)
})

test('an unprovisioned instance never sends raw capture; overload drops and flush is bounded', { timeout: 8000 }, async t => {
  const platform = await edge(t, { missingKeys: true })
  process.env.EMBER_KEY = platform.key
  const processor = createEmberProcessor()
  const provider = new BasicTracerProvider({ spanProcessors: [processor] })
  const tracer = provider.getTracer('test')
  for (let i = 0; i < 8300; i++) tracer.startSpan('operation').end()
  const { queued, dropped } = processor.stats()
  assert.ok(dropped > 0 && queued > 0)
  assert.equal(dropped + queued, 8300)
  await processor.shutdown()
  assert.ok(platform.registrations.length >= 1)
  assert.equal(platform.attempts.length, 0)
  assert.equal(processor.stats().accepted, 0)
})

test('401 re-enrolls and resends identical sealed bytes; database selectors remain usable', async t => {
  const platform = await edge(t, { refuseFirst: true })
  process.env.EMBER_KEY = platform.key
  const processor = createEmberProcessor()
  const provider = new BasicTracerProvider({ spanProcessors: [processor] })
  const span = provider.getTracer('test').startSpan('private-value', { kind: SpanKind.CLIENT, attributes: {
    'db.system': 'postgresql', 'db.operation.name': 'UPDATE', 'db.statement': 'private-value',
  } })
  span.recordException(new Error('private-value'))
  span.setStatus({ code: 2, message: 'private-value' })
  span.end()
  await Promise.all([processor.forceFlush(), processor.forceFlush()])
  assert.deepEqual(platform.registrations, ['shop', 'shop'])
  assert.equal(platform.attempts.length, 2)
  assert.deepEqual(platform.attempts[0], platform.attempts[1])
  assert.deepEqual(processor.stats(), { accepted: 1, dropped: 0, queued: 0 })
  const [stored] = platform.spans
  assert.equal(stored.kind, 3)
  assert.deepEqual(stored.attributes.map(a => [a.key, a.value]), [
    ['db.system.name', 'postgresql'], ['db.operation.name', 'UPDATE'],
  ])
  await provider.shutdown()
})
