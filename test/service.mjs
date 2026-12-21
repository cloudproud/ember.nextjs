import assert from 'node:assert/strict'
import { createServer, get } from 'node:http'
import { parentPort, workerData } from 'node:worker_threads'
import { getStats, onRequestError, register } from '@cloudproud/ember-nextjs'
import { traceAction, traceClient } from '@cloudproud/ember-nextjs/action'

process.env.EMBER_KEY = workerData.key
delete process.env.EMBER_SERVICE_NAME
process.env.VERCEL = '1'
process.env.VERCEL_PROJECT_NAME = 'shop'
const deferred = []
globalThis[Symbol.for('@vercel/request-context')] = { get: () => ({ waitUntil(work) {
  deferred.push(work)
  if (deferred.length === 2) Promise.all(deferred).then(() => parentPort.postMessage(getStats()))
} }) }
register()
register()
const both = Promise.withResolvers()
let requests = 0
const server = createServer(async (req, res) => {
  const failure = new Error('private-value')
  await assert.rejects(traceAction('save', async () => {
    if (++requests === 2) both.resolve()
    await traceClient({ rpc: 'grpc' }, () => both.promise)
    await new Promise((resolve, reject) => {
      get(`http://127.0.0.1:${workerData.upstream}/private-value`, response => {
        response.resume()
        response.on('end', resolve)
      }).on('error', reject)
    })
    throw failure
  }), error => error === failure)
  onRequestError(failure, req, { routeType: 'action', routePath: '/orders/[id]' })
  res.end('handled')
})
server.listen(0, '127.0.0.1', () => parentPort.postMessage(server.address().port))
