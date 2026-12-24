import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { openQueue } from '../dist/processor.js'
import { Span } from '../dist/span.js'
import { edge } from './edge.mjs'

process.env.EMBER_SERVICE_NAME = 'shop'
for (const name of ['EMBER_REDACT', 'EMBER_IDENTITY_KEY', 'EMBER_IDENTITY_KEY_FILE']) delete process.env[name]

// One list can serve every Ember SDK of a customer, so it names parts this one never sends.
const shared = `*credential* *private_key* *privatekey* *access_key* *accesskey* *signature* *.jwt *.otp *.cvv header.x-auth
  header.referer path.uri span.url.full span.url.query span.url.path span.http.url span.http.target span.db.query.text span.db.statement`

const text = stringValue => ({ stringValue })
const map = values => ({ kvlistValue: { values: Object.entries(values).map(([key, value]) => ({ key, value })) } })
const list = (...values) => ({ arrayValue: { values } })

function span(attributes) {
  const span = new Span('client', 3)
  for (const [key, value] of Object.entries(attributes)) span.attributes.push({ key, value })
  span.endTimeUnixNano = span.startTimeUnixNano
  return span
}

function event(...parts) {
  return { id: '1', ts: Date.now(), source: 'http', operation: [{ key: 'method', value: 'POST' }, { key: 'route', value: '/orders' }], parts }
}
const pairs = (name, values) => ({ name, encoding: 1, pairs: Object.entries(values).map(([key, value]) => ({ key, value })) })
const body = value => ({ name: 'body', encoding: 2, data: Buffer.from(JSON.stringify(value)).toString('base64') })

// Values starting with `drop` must be gone from the opened export, those starting with `keep` must be readable.
const cases = [
  ['secret names, nested', undefined, [
    event(
      pairs('query', { q: 'keep-query', session_id: 'drop-query' }), pairs('header', { 'x-api-key': 'drop-header', 'user-agent': 'keep-agent' }),
      body({ user: { password: 'drop-nested', id: 'keep-id' }, items: [{ token: { value: 'drop-under-token' }, sku: 'keep-sku' }], value: 'keep-value' }),
    ),
    span({
      'app.token': text('drop-token'), 'app.color': text('keep-color'), 'app.value': text('keep-attribute'),
      'app.config': map({ password: text('drop-map'), theme: map({ api_key: text('drop-deep'), value: text('keep-deep') }) }),
      'app.secrets': list(text('drop-list')),
    }),
  ]],
  ['credential names and secrets inside values', undefined, [
    event(
      pairs('query', { 'X-Amz-Signature': 'drop-signature', sort: 'keep-sort' }), pairs('header', { 'x-auth': 'drop-auth', referer: 'https://shop.example/keep-path?token=drop-referer&q=keep-term' }),
      body({ private_key: 'drop-private', credentials: [{ value: 'drop-credential' }], sort_key: 'keep-key', author: 'keep-author', option: 'keep-option' }),
    ),
    span({
      'url.full': text('https://user:drop-userinfo@shop.example/keep-url?api_key=drop-parameter&q=keep-search'),
      'app.items': list(map({ password: text('drop-in-list'), color: text('keep-in-list') })), 'app.raw': text('{"password":"drop-json","color":"keep-json"}'),
    }),
  ]],
  ['a generic value is redacted by its path only', 'body.setting.value, body.**.keys[].value, span.app.setting.value, span.app.items[].value', [
    event(body({ setting: { value: 'drop-setting', kind: 'keep-kind' }, value: 'keep-value', vault: { keys: [{ value: 'drop-key', id: 'keep-id' }] } })),
    span({
      'app.setting': map({ value: text('drop-map'), color: text('keep-color') }), 'app.value': text('keep-attribute'),
      'app.items': list(map({ value: text('drop-item'), sku: text('keep-item') })),
    }),
  ]],
  ['the last rule wins, also over a secret name', 'query.*, !query.limit, !span.app.token', [
    event(pairs('query', { q: 'drop-query', limit: 'keep-limit' })), span({ 'app.token': text('keep-token') }),
  ]],
  ['a rule for a whole nested attribute', 'span.app.config', [
    span({ 'app.config': map({ value: text('drop-value'), list: list(map({ password: text('drop-in-list') })) }), 'app.configured': text('keep-other') }),
  ]],
  ['rules shared with other SDKs', shared, [
    event(
      pairs('query', { 'X-Amz-Signature': 'drop-signature', q: 'keep-query' }), pairs('header', { referer: 'drop-referer', accept: 'keep-accept' }),
      body({ private_key: 'drop-private', credentials: [{ value: 'drop-credential' }], author: 'keep-author' }),
    ),
    span({ 'url.full': text('https://drop-user@shop.example'), 'db.query.template': text('keep-template'), 'server.address': text('keep-address') }),
  ]],
]

for (const [name, redact, items] of cases) {
  test(`sealed export: ${name}`, async t => {
    t.mock.method(console, 'warn', () => {})
    const platform = await edge(t)
    process.env.EMBER_KEY = platform.key
    const queue = openQueue({ redact })
    for (const item of items) queue.enqueue(item)
    await queue.shutdown()
    assert.deepEqual(queue.stats(), { accepted: items.length, dropped: 0, queued: 0 })
    const opened = [...platform.opened, ...platform.openedEvents].join('\n')
    // The input's own values, so that none is forgotten here.
    const sent = items.map(item => JSON.stringify(item) + (item.parts ?? []).map(p => p.data ? Buffer.from(p.data, 'base64') : '').join()).join()
    const expected = sent.match(/keep-[a-z-]+/g)
    assert.match(sent, /drop-/)
    assert.doesNotMatch(opened, /drop-/)
    assert.match(opened, /\[redacted\]/)
    for (const value of expected) assert.ok(opened.includes(value), value)
  })
}

test('credentials in requests, calls, SQL and errors never reach the export; the metadata does', async t => {
  for (const [rules, templates] of [['', 1], [`${shared} span.db.query.template`, 0]]) {
    const platform = await edge(t)
    const { stdout, stderr } = await promisify(execFile)(process.execPath, [
      '--no-warnings', fileURLToPath(new URL('./redaction-service.mjs', import.meta.url)),
    ], { env: { ...process.env, EMBER_KEY: platform.key, EMBER_REDACT: rules }, timeout: 10000 })
    assert.equal(JSON.parse(stdout).dropped, 0)
    const opened = [...platform.opened, ...platform.openedEvents].join('\n')
    assert.doesNotMatch(opened + stderr, /synthetic-secret/)
    for (const kept of ['/reset/[token]', 'POST', 'db.internal', 'orders', '127.0.0.1', 'ALTER']) assert.ok(opened.includes(kept), kept)
    assert.equal(opened.split('ALTER USER shop PASSWORD ?').length - 1, templates)
    assert.ok(platform.events.some(e => e.operation[0].value === 'POST' && e.operation[1].value === '/reset/[token]'))
  }
})
