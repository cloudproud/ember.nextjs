import { AsyncLocalStorage } from 'node:async_hooks'
import { eventsEnabled } from './http-event.js'
import { keepAlive, observeHttp } from './http.js'
import { observeDatabases } from './drivers.js'
import { observeActions } from './server-actions.js'
import { openQueue, type Options } from './processor.js'
import { active, install, sensor, Span } from './span.js'

export type { Options }

/** Only initialize in the Node.js runtime. Enrollment runs in the background. */
export function register(options: Options = {}) {
  if (sensor()) return
  const queue = openQueue(options)
  if (!queue) return
  const context = new AsyncLocalStorage<Span>()
  install({ queue, context, flushLate: () => keepAlive(queue) })
  observeHttp(queue, context, eventsEnabled(options.http))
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
