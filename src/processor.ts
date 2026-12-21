import { TraceFlags } from '@opentelemetry/api'
import type { ReadableSpan, SpanProcessor } from '@opentelemetry/sdk-trace-base'
import open from '../native/index.cjs'
import { project } from './span.js'

export interface EmberProcessor extends SpanProcessor {
  readonly service: string
  stats(): { accepted: number; dropped: number; queued: number }
}

/** Use this instead of register() when an existing provider owns tracing. */
export function createEmberProcessor(): EmberProcessor | undefined {
  if (process.env.NEXT_RUNTIME === 'edge') return
  const key = process.env.EMBER_KEY
  if (!key) return
  const service = process.env.EMBER_SERVICE_NAME ?? process.env.OTEL_SERVICE_NAME ?? process.env.VERCEL_PROJECT_NAME
  if (!service || !/^[A-Za-z0-9._-]{1,64}$/.test(service)) {
    console.warn('[Ember] Set EMBER_SERVICE_NAME to the enrolled service name; tracing disabled.')
    return
  }
  try {
    return new Processor(service, open(key, service))
  } catch {
    // Never log a loader or credential error: it can include configuration.
    console.warn('[Ember] Cannot start the sensor. Check EMBER_KEY and the native runtime.')
    return
  }
}

class Processor implements EmberProcessor {
  private closed = false

  constructor(readonly service: string, private readonly sensor: open.Sensor) {}

  stats() {
    return this.sensor.stats()
  }

  onStart() {}

  onEnd(span: ReadableSpan) {
    if (!this.closed && span.spanContext().traceFlags & TraceFlags.SAMPLED) {
      this.sensor.record(JSON.stringify(project(span)))
    }
  }

  async forceFlush() {
    // The Rust queue counts in-flight items too. Vercel invokes this hook
    // inside waitUntil. Bound the wait even if registration is unavailable.
    const deadline = performance.now() + 4000
    while (this.stats().queued && performance.now() < deadline) {
      const { promise, resolve } = Promise.withResolvers<void>()
      setTimeout(resolve, 50)
      await promise
    }
  }

  async shutdown() {
    this.closed = true
    await this.forceFlush()
    this.sensor.stop()
  }
}
