import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsyncLocalStorage } from 'node:async_hooks'
import { once } from 'node:events'
import { createServer, request } from 'node:http'
import golden from '../data/runtime/proto/vectors/operations.json' with { type: 'json' }
import { observeHttp } from '../dist/http.js'
import { install } from '../dist/span.js'
import { checkCases } from './standard.mjs'

const items = []
const queue = { enqueue(item) { items.push(structuredClone(item)) }, async forceFlush() {} }
const context = new AsyncLocalStorage()
install({ queue, context })
observeHttp(queue, context, { events: true })

// Next.js' own match metadata, as its router leaves it. test/next.mjs checks the events of a real application.
test('every answer Next.js can give follows the operation standard', async t => {
  const results = {}
  for (const { name, route, request: { method, target }, response, ends } of golden.cases) {
    let client
    const server = createServer((req, res) => {
      if (route) {
        const pathname = route.replace(/^\w+ /, '').replace(/{(\w+)}/g, '[$1]')
        const params = pathname.includes('[id]') ? { id: target.split('/').at(-1) } : null
        req[Symbol.for('NextInternalRequestMeta')] = { match: { definition: { pathname }, params } }
      }
      if (ends === 'aborted_before_response') return client.destroy()
      // Next.js answers for a handler that threw.
      res.writeHead(ends === 'handler_failed' ? 500 : response)
      if (ends === 'aborted_after_headers') return res.write('part', () => res.destroy())
      res.end()
    }).listen(0, '127.0.0.1')
    await once(server, 'listening')
    items.length = 0
    await new Promise(resolve => {
      client = request({ host: '127.0.0.1', port: server.address().port, method, path: target, agent: false }, answer => {
        answer.on('error', () => {}).on('close', resolve).resume()
      })
      client.on('error', resolve)
      client.end()
    })
    while (!items.some(item => item.kind === 2)) await new Promise(resolve => setTimeout(resolve, 5))
    await new Promise(resolve => setImmediate(resolve))
    const events = items.filter(item => item.source)
    assert.ok(events.length <= 1)
    results[name] = events[0] ?? null
    server.close()
  }
  checkCases(t, results)
})
