import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { SpanKind } from '@opentelemetry/api'
import { BasicTracerProvider } from '@opentelemetry/sdk-trace-base'
import { createEmberProcessor } from '@cloudproud/ember-nextjs'

delete process.env.VERCEL
const token = randomBytes(32).toString('hex')

test('no accidental remote plaintext, connection key, or credentials in URLs', () => {
  delete process.env.EMBER_COLLECTOR_URL
  delete process.env.EMBER_COLLECTOR_TOKEN
  assert.equal(createEmberProcessor(), undefined)
  process.env.EMBER_COLLECTOR_TOKEN = token
  for (const url of ['http://example.org/v1/traces', 'https://user:pass@example.org', 'not a URL']) {
    process.env.EMBER_COLLECTOR_URL = url
    assert.equal(createEmberProcessor(), undefined)
  }
  process.env.EMBER_COLLECTOR_URL = 'https://example.org/v1/traces'
  assert.ok(createEmberProcessor())
  process.env.EMBER_COLLECTOR_TOKEN = `emberkey1_${token}`
  assert.equal(createEmberProcessor(), undefined)
})

async function receiver(t, respond) {
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    respond(JSON.parse(body).resourceSpans[0].scopeSpans[0].spans, res, req)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  process.env.EMBER_COLLECTOR_TOKEN = token
  process.env.EMBER_COLLECTOR_URL = `http://127.0.0.1:${server.address().port}/v1/traces`
  const processor = createEmberProcessor()
  const provider = new BasicTracerProvider({ spanProcessors: [processor] })
  t.after(() => provider.shutdown())
  return { processor, tracer: provider.getTracer('test') }
}

test('drops overload without waiting; concurrent flushes neither lose nor duplicate the following batch', async t => {
  const first = Promise.withResolvers()
  const batches = []
  const { processor, tracer } = await receiver(t, (spans, response) => {
    batches.push(spans)
    if (batches.length === 1) first.resolve(response)
    else response.end('{}')
  })
  for (let i = 0; i < 513; i++) tracer.startSpan('operation').end()
  assert.equal(processor.stats().dropped, 1)
  const sending = processor.forceFlush()
  const response = await first.promise
  tracer.startSpan('last').end()
  const second = processor.forceFlush()
  const third = processor.forceFlush()
  response.end('{"partialSuccess":{"rejectedSpans":"2"}}')
  await Promise.all([sending, second, third])
  assert.deepEqual(batches.map(batch => batch.length), [512, 1])
  assert.equal(new Set(batches.flat().map(s => s.spanId)).size, 513)
  assert.deepEqual(processor.stats(), { accepted: 511, dropped: 3, queued: 0 })
})

test('does not follow a collector redirect or retry a rejection', async t => {
  const paths = []
  const { processor, tracer } = await receiver(t, (_, response, req) => {
    paths.push(req.url)
    if (paths.length === 1) response.writeHead(307, { location: '/elsewhere' })
    else response.writeHead(429)
    response.end()
  })
  for (let i = 0; i < 2; i++) {
    tracer.startSpan('work').end()
    await processor.forceFlush()
  }
  assert.deepEqual(paths, ['/v1/traces', '/v1/traces'])
  assert.equal(processor.stats().dropped, 2)
})

test('database selectors survive but statement text, exceptions, custom labels and raw URLs do not', async t => {
  const batches = []
  const { processor, tracer } = await receiver(t, (spans, res) => {
    batches.push(...spans)
    res.end('{}')
  })
  const span = tracer.startSpan('private', { kind: SpanKind.CLIENT, attributes: {
    'db.system': 'postgresql', 'db.operation.name': 'UPDATE', 'db.statement': 'private', 'url.full': 'private',
  } })
  span.recordException(new Error('private'))
  span.setStatus({ code: 2, message: 'private' })
  span.end()
  tracer.startSpan('private', { kind: SpanKind.SERVER, attributes: { 'http.target': '/private' } }).end()
  await processor.shutdown()
  assert.doesNotMatch(JSON.stringify(batches), /private/)
  assert.deepEqual(batches[0].attributes, [
    { key: 'db.system.name', value: { stringValue: 'postgresql' } },
    { key: 'db.operation.name', value: { stringValue: 'UPDATE' } },
  ])
  assert.equal(batches[0].kind, 3)
  assert.deepEqual(batches[1].attributes, [])
})
