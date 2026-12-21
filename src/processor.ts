import { Worker } from 'node:worker_threads'
import { crc32 } from 'node:zlib'
import { TraceFlags } from '@opentelemetry/api'
import type { ReadableSpan, SpanProcessor } from '@opentelemetry/sdk-trace-base'
import { project } from './span.js'
import source from './worker-source.js'

export interface EmberProcessor extends SpanProcessor {
  readonly service: string
  stats(): { accepted: number; dropped: number; queued: number }
}

/** Use this instead of register() when an existing provider owns tracing. */
export function createEmberProcessor(): EmberProcessor | undefined {
  if (process.env.NEXT_RUNTIME === 'edge') return
  const key = process.env.EMBER_KEY?.trim()
  if (!key) return
  const service = process.env.EMBER_SERVICE_NAME ?? process.env.OTEL_SERVICE_NAME ?? process.env.VERCEL_PROJECT_NAME
  if (!service || !/^[A-Za-z0-9._-]{1,64}$/.test(service)) {
    console.warn('[Ember] Set EMBER_SERVICE_NAME to the enrolled service name; tracing disabled.')
    return
  }
  const encoded = key.length <= 4096 && /^emberkey1_([\w-]+)$/.exec(key)?.[1]
  const raw = Buffer.from(encoded || '', 'base64url')
  const connection = raw.subarray(0, -4)
  try {
    if (!encoded || raw.length <= 4 || raw.toString('base64url') !== encoded || crc32(connection) !== raw.readUInt32BE(connection.length)) {
      console.warn('[Ember] Invalid EMBER_KEY; tracing disabled.')
      return
    }
    // Only the bundled program is evaluated. Never interpolate credentials or request data.
    const worker = new Worker(source, {
      eval: true, execArgv: [], env: {}, name: 'ember',
      workerData: { connection: Uint8Array.from(connection), service, allowHttp: process.env.EMBER_ALLOW_INSECURE_HTTP === '1' },
    })
    return new Processor(service, worker)
  } catch {
    console.warn('[Ember] Cannot start the sensor worker; tracing disabled.')
  } finally {
    raw.fill(0)
  }
}

class Processor implements EmberProcessor {
  private closed = false
  private accepted = 0
  private dropped = 0
  private completed = 0
  private pending: string[] = []
  private bytes = 0
  private inFlight = 0
  private inFlightBytes = 0
  private timer?: NodeJS.Timeout
  private flushTarget = 0
  private readonly waiters = new Set<() => void>()

  constructor(readonly service: string, private readonly worker: Worker) {
    worker.on('message', (accepted: number) => {
      this.accepted += accepted
      this.dropped += this.inFlight - accepted
      this.completed += this.inFlight
      this.bytes -= this.inFlightBytes
      this.inFlight = this.inFlightBytes = 0
      for (const notify of this.waiters) notify()
      this.schedule()
    })
    worker.on('error', () => console.warn('[Ember] Sensor worker failed; check the connection key and runtime.'))
    worker.on('exit', () => {
      this.closed = true
      clearTimeout(this.timer)
      this.dropped += this.inFlight + this.pending.length
      this.inFlight = this.pending.length = 0
      for (const notify of this.waiters) notify()
    })
    worker.unref()
  }

  stats() {
    return { accepted: this.accepted, dropped: this.dropped, queued: this.pending.length + this.inFlight }
  }

  onStart() {}

  onEnd(span: ReadableSpan) {
    if (!(span.spanContext().traceFlags & TraceFlags.SAMPLED)) return
    if (this.closed || this.pending.length + this.inFlight >= 8192) {
      this.dropped++
      return
    }
    const item = JSON.stringify(project(span))
    const size = Buffer.byteLength(item)
    if (this.bytes + size > 4 << 20) {
      this.dropped++
      return
    }
    this.pending.push(item)
    this.bytes += size
    this.schedule()
  }

  // Keep only one message in flight. A slow or unreachable platform must not
  // move the bounded queue into an unbounded worker message channel.
  private schedule() {
    if (this.inFlight || !this.pending.length) return
    if (this.pending.length >= 256 || this.completed < this.flushTarget) {
      this.send()
    } else if (!this.timer) {
      this.timer = setTimeout(() => this.send(), 500).unref()
    }
  }

  private send() {
    clearTimeout(this.timer)
    this.timer = undefined
    const batch = this.pending.splice(0, 256)
    this.inFlight = batch.length
    for (const item of batch) this.inFlightBytes += Buffer.byteLength(item)
    this.worker.postMessage(batch)
  }

  // Vercel calls this inside waitUntil. Wait only for spans already enqueued,
  // not later requests using the same warm instance.
  async forceFlush() {
    const target = this.completed + this.pending.length + this.inFlight
    if (target === this.completed) return
    this.flushTarget = target
    const { promise, resolve } = Promise.withResolvers<void>()
    const notify = () => {
      if (this.completed >= target || (!this.inFlight && !this.pending.length)) resolve()
    }
    this.waiters.add(notify)
    const timeout = setTimeout(resolve, 4000)
    this.schedule()
    await promise
    clearTimeout(timeout)
    this.waiters.delete(notify)
  }

  async shutdown() {
    this.closed = true
    await this.forceFlush()
    await this.worker.terminate()
  }
}
