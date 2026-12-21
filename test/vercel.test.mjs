import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:https'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setDefaultCACertificates } from 'node:tls'
import { randomBytes } from 'node:crypto'
import { context, SpanKind, trace } from '@opentelemetry/api'
import { createEmberProcessor, getStats, onRequestError, register } from '@cloudproud/ember-nextjs'
import { traceAction } from '@cloudproud/ember-nextjs/action'

test('Vercel waitUntil flushes a remote request with local action children and bounded errors', async t => {
  const spans = []
  const token = randomBytes(32).toString('hex')
  // Trust only a one-use certificate in this isolated test process.
  const dir = mkdtempSync(join(tmpdir(), 'ember-tls-'))
  t.after(() => rmSync(dir, { recursive: true }))
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1',
    '-nodes', '-days', '1', '-subj', '/CN=collector', '-addext', 'subjectAltName=IP:127.0.0.1',
    '-keyout', 'key.pem', '-out', 'cert.pem'], { cwd: dir, stdio: 'ignore' })
  const cert = readFileSync(join(dir, 'cert.pem'))
  setDefaultCACertificates([cert])
  const server = createServer({ cert, key: readFileSync(join(dir, 'key.pem')) }, async (req, res) => {
    if (req.headers.authorization !== `Bearer ${token}`) return res.writeHead(401).end()
    let body = ''
    for await (const chunk of req) body += chunk
    spans.push(...JSON.parse(body).resourceSpans[0].scopeSpans[0].spans)
    res.end('{}')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  process.env.EMBER_COLLECTOR_TOKEN = token
  process.env.VERCEL = '1'
  delete process.env.EMBER_COLLECTOR_URL
  assert.equal(createEmberProcessor(), undefined)
  process.env.EMBER_COLLECTOR_URL = `https://127.0.0.1:${server.address().port}/v1/traces`
  process.env.VERCEL_PROJECT_NAME = 'shop'
  const deferred = []
  const key = Symbol.for('@vercel/request-context')
  globalThis[key] = { get: () => ({ headers: {}, waitUntil(work) { deferred.push(work) } }) }
  t.after(() => { delete globalThis[key] })
  register()
  register()
  const parent = { traceId: '1'.repeat(32), spanId: '2'.repeat(16), isRemote: true, traceFlags: 1 }
  const remote = trace.setSpanContext(context.active(), parent)
  await trace.getTracer('next.js').startActiveSpan('POST /private', {
    kind: SpanKind.SERVER, attributes: { 'next.route': '/orders/[id]', 'http.method': 'POST' },
  }, remote, async root => {
    const failure = new Error('private')
    await assert.rejects(traceAction('save', async () => { throw failure }), e => e === failure)
    onRequestError(failure, { headers: { cookie: 'private' } }, { routeType: 'action' })
    root.end()
  })
  assert.equal(deferred.length, 1)
  await deferred[0]()
  assert.deepEqual(getStats(), { accepted: 3, dropped: 0, queued: 0 })
  assert.doesNotMatch(JSON.stringify(spans), /private/)
  const root = spans.find(s => s.kind === 2)
  assert.equal(root.parentSpanId, parent.spanId)
  assert.equal(root.flags, 0x301)
  assert.equal(root.attributes.find(a => a.key === 'http.route').value.stringValue, '/orders/[id]')
  const children = spans.filter(s => s.parentSpanId === root.spanId && s.flags === 0x101)
  assert.deepEqual(children.map(s => s.name), ['action:save', 'error:action'])
  assert.equal(children[1].status.code, 2)
})
