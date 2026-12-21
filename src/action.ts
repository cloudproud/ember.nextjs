import { trace } from '@opentelemetry/api'
import { actionName, scope } from './span.js'

/** Name must be a static operation label, never a request value. */
export async function traceAction<T>(name: string, run: () => Promise<T>): Promise<T> {
  if (!actionName.test(name) || !trace.getActiveSpan()?.isRecording()) return run()
  return trace.getTracer(scope).startActiveSpan(`action:${name}`, async span => {
    try {
      return await run()
    } finally {
      // Redirects and notFound also throw. Only Next knows which throws are
      // actual failures; report those in onRequestError instead.
      span.end()
    }
  })
}
