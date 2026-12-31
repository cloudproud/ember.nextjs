import { AsyncLocalStorage } from 'node:async_hooks'
import { accessTables } from './access.js'
import { clientReader, type ReadClient } from './client-address.js'
import { fingerprintReader, type ReadFingerprint } from './fingerprint.js'
import { eventsEnabled, pathsEnabled } from './http-event.js'
import { keepAlive, observeHttp } from './http.js'
import { observeDatabases } from './drivers.js'
import { observeActions } from './server-actions.js'
import { openQueue, type Options } from './processor.js'
import { active, install, sensor, Span } from './span.js'

export type { Options }

/** Only initialize in the Node.js runtime. Enrollment runs in the background. */
export function register(options: Options = {}) {
  if (sensor() || process.env.NEXT_RUNTIME === 'edge') return
  let client: ReadClient | undefined
  let fingerprint: ReadFingerprint
  try {
    client = clientReader(options)
    fingerprint = fingerprintReader(options)
  } catch {
    console.warn('[Ember] trustedProxies (EMBER_TRUSTED_PROXIES) must be networks such as 10.0.0.0/8; tracing disabled.')
    return
  }
  const queue = openQueue(options)
  if (!queue) return
  const context = new AsyncLocalStorage<Span>()
  install({ queue, context, flushLate: () => keepAlive(queue) })
  observeHttp(queue, context, {
    events: eventsEnabled(options.http), paths: pathsEnabled(options.unmatchedPaths), client, fingerprint,
    tables: accessTables(options),
  })
  const load = process.getBuiltinModule?.('node:module').createRequire(`${process.cwd()}/package.json`)
  if (!load) return
  observeActions(load)
  observeDatabases(load)
}

export function getStats() {
  return sensor()?.queue.stats()
}

/** Never serialize an exception, request URL, headers, stack, or React digest. */
export function onRequestError(_error: unknown, _request: unknown, context: { routeType: string; routePath?: string }) {
  const current = sensor()
  if (!current) return
  const type = ['render', 'route', 'action', 'proxy', 'middleware'].includes(context.routeType)
    ? context.routeType : 'server'
  const span = new Span(`error:${type}`, 1, active())
  span.route(context.routePath)
  span.finish(current.queue, true)
}
