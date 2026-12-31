import type { AsyncLocalStorage } from 'node:async_hooks'
import { subscribe } from 'node:diagnostics_channel'
import type { EventEmitter } from 'node:events'
import { IncomingMessage, type ClientRequest, type ServerResponse } from 'node:http'
import { Access, attempt } from './access.js'
import type { ReadClient } from './client-address.js'
import type { ReadFingerprint } from './fingerprint.js'
import { countBody, httpEvent } from './http-event.js'
import type { Queue } from './processor.js'
import { active, remoteParent, Span } from './span.js'
import { rememberAction } from './server-actions.js'

const nextMeta = Symbol.for('NextInternalRequestMeta')
interface NextRequest extends IncomingMessage {
  [nextMeta]?: NextMeta
}
interface NextMeta {
  match?: { definition?: { pathname?: string }; params?: Record<string, unknown> | null }
  isRSCRequest?: boolean
}
interface ServerEvent {
  request: NextRequest
  response: ServerResponse
}
interface Capture {
  /** Send an HTTP event beside each request's span. */
  events?: boolean
  /** Name an unmatched request by its path. */
  paths?: boolean
  client?: ReadClient
  fingerprint?: ReadFingerprint
  /** The tables a framework keeps for itself. Without it nothing is noted of who got which records. */
  tables?: ReadonlySet<string>
}
interface ClientEvent {
  request: ClientRequest | { origin: string | URL; method: string }
  response?: { statusCode?: number }
}

interface Invocation {
  waitUntil?: (work: Promise<void>) => void
}
interface Current {
  root: Span
  initial?: Invocation
  match?: NextMeta['match']
  /** The URL before Next.js rewrites it. Set with `size` when events are on. */
  url?: string
  size?: () => number
}
const vercel = Symbol.for('@vercel/request-context')
const next = Symbol.for('@next/request-context')
const platform = globalThis as typeof globalThis & {
  [key in typeof vercel | typeof next]?: { get(): Invocation | undefined }
}

// A serverless runtime can freeze between requests, before the queue's next batch.
export function keepAlive(queue: Queue, scope = invocation()) {
  scope?.waitUntil?.(queue.forceFlush())
}

function invocation() {
  return platform[vercel]?.get() ?? platform[next]?.get()
}

// Diagnostics callbacks run synchronously in other people's HTTP code. Node
// promotes subscriber exceptions to uncaughtException; drop the event instead.
function listen<T>(channel: string, handler: (event: T) => void) {
  subscribe(channel, event => {
    try { handler(event as T) } catch { /* instrumentation must not interrupt I/O */ }
  })
}

// `next start` listens before loading instrumentation. Requests accepted during
// startup resume together after register(), too late for request.start. Observe
// only Next's first metadata assignment, then remove the accessor after that turn.
function onRouterReady(begin: (request: NextRequest) => void) {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return
  const proto: NextRequest = IncomingMessage.prototype
  if (nextMeta in proto || !Object.isExtensible(proto)) return
  let ready = false
  function set(this: NextRequest, value: NextRequest[typeof nextMeta]) {
    Object.defineProperty(this, nextMeta, { value, writable: true, enumerable: true, configurable: true })
    if (!ready) {
      ready = true
      setImmediate(() => {
        if (Object.getOwnPropertyDescriptor(proto, nextMeta)?.set === set) delete proto[nextMeta]
      })
    }
    try { begin(this) } catch { /* leave Next's own metadata intact */ }
  }
  Object.defineProperty(proto, nextMeta, { set, configurable: true })
}

// Node 24 delivers a body's later chunks and the end of a slow response outside
// the request's context. Restore it for listeners that have none.
function keepContext(emitter: EventEmitter, context: AsyncLocalStorage<Span>, root: Span) {
  const emit = emitter.emit
  emitter.emit = function (...args) {
    return context.getStore() ? emit.apply(this, args) : context.run(root, () => emit.apply(this, args))
  }
}

// A ClientRequest doesn't expose its port. Node's Host header names one that isn't
// the default; for a service's own Host header, use the connected socket.
function peer(span: Span, request: ClientRequest) {
  const { host, protocol, socketPath } = request as ClientRequest & { socketPath?: string }
  if (socketPath) return
  const target = URL.parse(`${protocol}//${request.getHeader('host')}`)
  const same = target?.hostname.replace(/^\[|\]$/g, '') === host.replace(/^\[|\]$/g, '').toLowerCase()
  span.peer(host, protocol, same ? Number(target?.port) : request.socket?.remotePort)
}

// To render an error or not-found page, Next replaces the match of the route that
// failed. Keep the last match that isn't such a page; without one, nothing matched.
const statusPage = /^\/(?:_error|_not-found|_global-error|404|500)$/
function watchMatch(request: NextRequest, matched: (match: NextMeta['match']) => void) {
  function watch(meta: NextMeta) {
    let match = meta.match
    matched(match)
    Object.defineProperty(meta, 'match', {
      get: () => match, set(value) { matched(match = value) }, enumerable: true, configurable: true,
    })
  }
  const meta = request[nextMeta]
  if (meta) return watch(meta)
  Object.defineProperty(request, nextMeta, { configurable: true, set(value: NextMeta) {
    Object.defineProperty(this, nextMeta, { value, writable: true, enumerable: true, configurable: true })
    try { watch(value) } catch { /* leave Next's own metadata intact */ }
  } })
}

export function observeHttp(queue: Queue, context: AsyncLocalStorage<Span>, { events, paths = true, client, fingerprint, tables }: Capture = {}) {
  const requests = new WeakMap<NextRequest, Current>()
  function begin(request: NextRequest) {
    if (requests.has(request)) return
    const header = request.headers.traceparent
    const root = new Span('request', 2, typeof header === 'string' ? remoteParent(header) : undefined)
    root.method(request.method)
    const address = client?.(request)
    if (address) root.text('client.address', address)
    fingerprint?.(request, root)
    if (request.method === 'POST') rememberAction(root, request.headers['next-action'])
    // Each dispatch (including keep-alive) replaces the context for new work.
    context.enterWith(root)
    keepContext(request, context, root)
    const current: Current = { root, initial: invocation() }
    requests.set(request, current)
    watchMatch(request, match => {
      const pathname = match?.definition?.pathname
      if (pathname && !statusPage.test(pathname)) current.match = match
    })
  }
  function complete({ request, response }: ServerEvent) {
    const current = requests.get(request)
    if (!current) return
    requests.delete(request)
    const { root, initial, match, url, size } = current
    const template = match?.definition?.pathname
    // Never substitute the actual URL, query, invokePath or request headers.
    // Interception markers such as (.) are outside the platform's route alphabet.
    root.route(template?.replace(/[^A-Za-z0-9_./{}:*$[\]-]/g, '_'), request[nextMeta]?.isRSCRequest)
    root.finish(queue, !response.writableFinished, response.headersSent ? response.statusCode : undefined)
    const event = size && httpEvent(root, request, response, size(), { url: url!, template, params: match?.params }, paths)
    const { access } = root
    root.access = undefined
    const noted = attempt(() => access?.finish())
    if (event) queue.enqueue(event.unmatched ? event : { ...event, ...noted })
    keepAlive(queue, initial)
  }
  function observe(event: ServerEvent) {
    begin(event.request)
    const current = requests.get(event.request)
    if (current) {
      keepContext(event.response, context, current.root)
      if (events) {
        current.url = event.request.url
        current.size = countBody(event.response)
        if (tables) current.root.access = new Access(tables)
      }
    }
    event.response.once('close', () => {
      if (!event.response.writableFinished) {
        try { complete(event) } catch { /* disconnected request */ }
      }
    })
  }
  onRouterReady(request => {
    // Node keeps the response being written on its socket. Without it, only the span is left.
    const response = (request.socket as typeof request.socket & { _httpMessage?: ServerResponse })._httpMessage
    if (response?.req === request && !response.headersSent) observe({ request, response })
    else begin(request)
  })
  listen('http.server.request.start', observe)
  listen('http.server.response.finish', complete)

  // A pooled socket's completion can run under a different request's context.
  // Use object identity, not the current async store, to end the original span.
  const clients = new WeakMap<object, Span>()
  function start({ request }: ClientEvent) {
    const parent = active()
    if (!parent || clients.has(request)) return
    const span = new Span('client', 3, parent)
    span.method(request.method)
    if ('origin' in request) {
      const origin = typeof request.origin === 'string' ? URL.parse(request.origin) : request.origin
      if (origin) span.peer(origin.hostname, origin.protocol, Number(origin.port))
    } else {
      request.once('close', () => end({ request }))
    }
    clients.set(request, span)
  }
  function end({ request, response }: ClientEvent) {
    const span = clients.get(request)
    if (!span || (response?.statusCode && response.statusCode < 200 && response.statusCode !== 101)) return
    clients.delete(request)
    if (!('origin' in request)) peer(span, request)
    span.finish(queue, !response, response?.statusCode)
  }
  listen('undici:request:create', start)
  listen('undici:request:headers', end)
  listen('undici:request:error', end)
  listen('http.client.request.created', start)
  listen('http.client.request.start', start)
  listen('http.client.response.finish', end)
  listen('http.client.request.error', end)
}
