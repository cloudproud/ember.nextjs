import { context, TraceFlags } from '@opentelemetry/api'
import { suppressTracing } from '@opentelemetry/core'
import type { ReadableSpan, SpanProcessor } from '@opentelemetry/sdk-trace-base'
import { project, scope, text, type OtlpSpan } from './span.js'

const capacity = 512
const delay = 500

interface Config {
  endpoint: string
  token: string
  service: string
}

export interface EmberProcessor extends SpanProcessor {
  stats(): { accepted: number; dropped: number; queued: number }
}

/** Add this processor to an existing provider instead of registering another one. */
export function createEmberProcessor(): EmberProcessor | undefined {
  const token = process.env.EMBER_COLLECTOR_TOKEN?.trim()
  const url = process.env.EMBER_COLLECTOR_URL ?? 'http://127.0.0.1:4318/v1/traces'
  const service = process.env.EMBER_SERVICE_NAME ?? process.env.OTEL_SERVICE_NAME ?? process.env.VERCEL_PROJECT_NAME ?? 'nextjs'
  if (!token && !process.env.EMBER_COLLECTOR_URL) return
  const endpoint = URL.canParse(url) ? new URL(url) : undefined
  const local = process.env.VERCEL !== '1' && endpoint && ['127.0.0.1', '[::1]', 'localhost'].includes(endpoint.hostname)
  if (!token || token.startsWith('emberkey1_') || token.length > 256 || !/^[\w.~+/-]{32,}=*$/.test(token) ||
      !endpoint || endpoint.username || endpoint.password || endpoint.search || endpoint.hash ||
      !(endpoint.protocol === 'https:' || (local && endpoint.protocol === 'http:')) ||
      !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(service)) {
    console.warn('[Ember] Invalid collector URL, local bearer token or service name; tracing disabled.')
    return
  }
  return new Processor({ endpoint: endpoint.href, token, service })
}

class Processor implements EmberProcessor {
  private pending: OtlpSpan[] = []
  private timer?: NodeJS.Timeout
  private sending?: Promise<void>
  private closed = false
  private accepted = 0
  private dropped = 0
  readonly #config: Config
  // Capture before registration so Next's subsequent fetch wrapper never
  // instruments a collector request as part of the service's own activity.
  readonly #fetch = globalThis.fetch.bind(globalThis)

  constructor(config: Config) {
    this.#config = config
  }

  stats() {
    return { accepted: this.accepted, dropped: this.dropped, queued: this.pending.length }
  }

  onStart() {}

  onEnd(span: ReadableSpan) {
    if (this.closed || !(span.spanContext().traceFlags & TraceFlags.SAMPLED)) return
    if (this.pending.length === capacity) {
      this.dropped++
      return
    }
    this.pending.push(project(span))
    if (!this.timer) {
      this.timer = setTimeout(() => void this.forceFlush(), delay)
      this.timer.unref?.()
    }
  }

  async forceFlush(): Promise<void> {
    // Concurrent Vercel invocations can flush while the previous batch is on
    // the wire. Share its promise, then pick up only work not already drained.
    while (this.sending) await this.sending
    clearTimeout(this.timer)
    this.timer = undefined
    if (!this.pending.length) return
    const batch = this.pending
    this.pending = []
    this.sending = this.post(batch).finally(() => { this.sending = undefined })
    await this.sending
  }

  async shutdown() {
    this.closed = true
    await this.forceFlush()
  }

  private async post(spans: OtlpSpan[]) {
    const { endpoint, token, service } = this.#config
    const resource = { attributes: [text('service.name', service)] }
    const scopeSpans = [{ scope: { name: scope }, spans }]
    try {
      const init: RequestInit & { opentelemetry: { ignore: true } } = {
        method: 'POST', redirect: 'error', cache: 'no-store', credentials: 'omit',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ resourceSpans: [{ resource, scopeSpans }] }),
        signal: AbortSignal.timeout(2000), opentelemetry: { ignore: true },
      }
      const response = await context.with(suppressTracing(context.active()), () => this.#fetch(endpoint, init))
      if (!response.ok) {
        await response.body?.cancel()
        this.dropped += spans.length
        return
      }
      const result = await response.json()
      const rejected = Number(result.partialSuccess?.rejectedSpans ?? 0)
      if (!Number.isInteger(rejected) || rejected < 0 || rejected > spans.length) {
        this.dropped += spans.length
        return
      }
      this.accepted += spans.length - rejected
      this.dropped += rejected
    } catch {
      // Neither transport errors nor collector diagnostics may reach the request or logs.
      this.dropped += spans.length
    }
  }
}
