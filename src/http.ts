import type { AsyncLocalStorage } from 'node:async_hooks'
import { subscribe } from 'node:diagnostics_channel'
import { IncomingMessage, type ClientRequest, type ServerResponse } from 'node:http'
import type { Queue } from './processor.js'
import { active, remoteParent, Span } from './span.js'
import { rememberAction } from './server-actions.js'

const nextMeta = Symbol.for('NextInternalRequestMeta')
interface NextRequest extends IncomingMessage {
  [nextMeta]?: { match?: { definition?: { pathname?: string } }; isRSCRequest?: boolean }
}
interface ServerEvent {
  request: NextRequest
  response: ServerResponse
}
interface ClientEvent {
  request: ClientRequest | { origin: string | URL; method: string }
  response?: { statusCode?: number }
}

interface Invocation {
  waitUntil?: (work: Promise<void>) => void
}
const vercel = Symbol.for('@vercel/request-context')
const next = Symbol.for('@next/request-context')
const platform = globalThis as typeof globalThis & {
  [key in typeof vercel | typeof next]?: { get(): Invocation | undefined }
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

export function observeHttp(queue: Queue, context: AsyncLocalStorage<Span>) {
  const requests = new WeakMap<NextRequest, { root: Span; initial?: Invocation }>()
  function begin(request: NextRequest) {
    if (requests.has(request)) return
    const header = request.headers.traceparent
    const root = new Span('request', 2, typeof header === 'string' ? remoteParent(header) : undefined)
    root.method(request.method)
    if (request.method === 'POST') rememberAction(root, request.headers['next-action'])
    // Each dispatch (including keep-alive) replaces the context for new work.
    context.enterWith(root)
    requests.set(request, { root, initial: invocation() })
  }
  function complete({ request, response }: ServerEvent) {
    const current = requests.get(request)
    if (!current) return
    requests.delete(request)
    const { root, initial } = current
    // Never substitute the actual URL, query, invokePath or request headers.
    const meta = request[nextMeta]
    root.route(meta?.match?.definition?.pathname, meta?.isRSCRequest)
    root.finish(queue, !response.writableFinished, response.headersSent ? response.statusCode : undefined)
    const scope = initial ?? invocation()
    scope?.waitUntil?.(queue.forceFlush())
  }
  onRouterReady(begin)
  listen<ServerEvent>('http.server.request.start', event => {
    begin(event.request)
    event.response.once('close', () => {
      if (!event.response.writableFinished) {
        try { complete(event) } catch { /* disconnected request */ }
      }
    })
  })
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
      span.peer(request.host, request.protocol, request.socket?.remotePort)
      request.once('close', () => end({ request }))
    }
    clients.set(request, span)
  }
  function end({ request, response }: ClientEvent) {
    const span = clients.get(request)
    if (!span || (response?.statusCode && response.statusCode < 200 && response.statusCode !== 101)) return
    clients.delete(request)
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
