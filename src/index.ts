import { active, sensor, Span, start } from '@cloudproud/ember-nodejs/framework'
import { observeHttp } from './http.js'
import { observeActions } from './server-actions.js'

declare const SDK_VERSION: string

/** Only initialize in the Node.js runtime. Enrollment runs in the background. */
export function register() {
  if (process.env.NEXT_RUNTIME === 'edge') return
  const current = start({ sdk: 'nextjs', version: SDK_VERSION, service: process.env.VERCEL_PROJECT_NAME })
  if (!current) return
  observeHttp(current.queue, current.context)
  const load = process.getBuiltinModule('node:module').createRequire(`${process.cwd()}/package.json`)
  observeActions(load)
  current.observeDatabases(load, process.env.NEXT_RUNTIME === 'nodejs')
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
