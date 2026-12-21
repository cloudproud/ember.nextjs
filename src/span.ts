import { SpanKind, type HrTime } from '@opentelemetry/api'
import type { ReadableSpan } from '@opentelemetry/sdk-trace-base'

export const scope = '@cloudproud/ember-nextjs'
export const actionName = /^[A-Za-z_][A-Za-z0-9._-]{0,95}$/
const route = /^\/[A-Za-z0-9_./{}:*$\[\]-]{0,127}$/
const method = /^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS|CONNECT|TRACE)$/
const selector = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/

export interface OtlpSpan {
  traceId: string
  spanId: string
  parentSpanId?: string
  flags: number
  name: string
  kind: number
  attributes: { key: string; value: { stringValue: string } | { intValue: string } | { boolValue: boolean } }[]
  startTimeUnixNano: string
  endTimeUnixNano: string
  status: { code: number }
}

function nanos([seconds, fraction]: HrTime) {
  return String(BigInt(seconds) * 1_000_000_000n + BigInt(fraction))
}

export function text(key: string, stringValue: string) {
  return { key, value: { stringValue } }
}

// Project into protobuf JSON. Never retain the source span: names, events,
// resources, links and arbitrary attributes can all contain customer data.
export function project(span: ReadableSpan): OtlpSpan {
  const { traceId, spanId, traceFlags } = span.spanContext()
  const parent = span.parentSpanContext
  const a = span.attributes
  const attributes = []
  const httpMethod = a['http.request.method'] ?? a['http.method']
  if (typeof httpMethod === 'string' && method.test(httpMethod)) {
    attributes.push(text('http.request.method', httpMethod))
  }
  const status = a['http.response.status_code'] ?? a['http.status_code']
  if (typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599) {
    attributes.push({ key: 'http.response.status_code', value: { intValue: String(status) } })
  }
  let name = 'internal'
  if (span.kind === SpanKind.SERVER) {
    name = 'request'
    const template = a['http.route'] ?? a['next.route']
    if (typeof template === 'string' && route.test(template)) attributes.push(text('http.route', template))
    if (typeof a['next.rsc'] === 'boolean') attributes.push({ key: 'next.rsc', value: { boolValue: a['next.rsc'] } })
  } else if (span.kind === SpanKind.CLIENT) {
    name = 'client'
    for (const key of ['db.system', 'db.operation', 'rpc.system']) {
      const value = a[`${key}.name`] ?? a[key]
      if (typeof value === 'string' && selector.test(value)) attributes.push(text(`${key}.name`, value))
    }
    const host = a['server.address'] ?? a['net.peer.name']
    const port = a['server.port'] ?? a['net.peer.port']
    if (typeof host === 'string' && /^[a-zA-Z0-9.:[\]_-]{1,253}$/.test(host)) attributes.push(text('server.address', host))
    if (typeof port === 'number' && Number.isInteger(port) && port > 0 && port <= 65535) {
      attributes.push({ key: 'server.port', value: { intValue: String(port) } })
    }
    const scheme = a['url.scheme'] ?? a['http.scheme']
    if (scheme === 'http' || scheme === 'https') attributes.push(text('url.scheme', scheme))
  } else if (span.instrumentationScope.name === scope && /^(action|error):[A-Za-z_][A-Za-z0-9._-]{0,95}$/.test(span.name)) {
    name = span.name
  } else if (typeof a['next.span_type'] === 'string' && selector.test(a['next.span_type'])) {
    name = a['next.span_type']
  }
  // OTLP numbers kinds from 1, the JS API from 0. Ember uses the remote
  // parent bits to distinguish inbound requests from nested SERVER spans.
  return {
    traceId: Buffer.from(traceId, 'hex').toString('base64'),
    spanId: Buffer.from(spanId, 'hex').toString('base64'),
    parentSpanId: parent && Buffer.from(parent.spanId, 'hex').toString('base64'),
    flags: (traceFlags & 0xff) | (parent ? (parent.isRemote ? 0x300 : 0x100) : 0),
    name, kind: span.kind + 1, attributes,
    startTimeUnixNano: nanos(span.startTime), endTimeUnixNano: nanos(span.endTime),
    status: { code: span.status.code },
  }
}
