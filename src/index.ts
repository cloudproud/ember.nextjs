import { SpanStatusCode, trace } from '@opentelemetry/api'
import { registerOTel } from '@vercel/otel'
import { createEmberProcessor, type EmberProcessor } from './processor.js'
import { scope } from './span.js'

export { createEmberProcessor, type EmberProcessor }

const installed = Symbol.for('@cloudproud/ember-nextjs.processor')
const runtime = globalThis as typeof globalThis & { [installed]?: EmberProcessor }

/** Only initialize in the Node.js runtime. Enrollment runs in the background. */
export function register() {
  if (runtime[installed]) return
  const processor = createEmberProcessor()
  if (!processor) return
  registerOTel({
    serviceName: processor.service,
    spanProcessors: [processor],
    flushTimeoutMillis: 4500,
  })
  runtime[installed] = processor
}

export function getStats() {
  return runtime[installed]?.stats()
}

/** Never serialize an exception, request URL, headers, stack, or React digest. */
export function onRequestError(_error: unknown, _request: unknown, context: { routeType: string }) {
  if (!trace.getActiveSpan()?.isRecording()) return
  const type = ['render', 'route', 'action', 'proxy', 'middleware'].includes(context.routeType)
    ? context.routeType : 'server'
  trace.getTracer(scope).startSpan(`error:${type}`).setStatus({ code: SpanStatusCode.ERROR }).end()
}
