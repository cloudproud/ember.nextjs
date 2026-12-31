import { manualDatabase } from './database.js'
import { active, sensor, Span } from './span.js'

export { claim, recordStatement, setPerson } from './access.js'

async function runSpan<T>(span: Span, run: () => T | Promise<T>, action = false): Promise<T> {
  const { queue, context } = sensor()!
  let failed = false
  try {
    return await context.run(span, run)
  } catch (error) {
    // Redirects and notFound also throw in Server Actions. Only Next knows
    // which throws are failures; report those through onRequestError instead.
    failed = !action
    throw error
  } finally {
    span.finish(queue, failed)
  }
}

/**
 * Name something the client's software shows of itself, such as the version of your app, so that Ember can follow a
 * client that changes its address. The last value of a key wins, also over the SDK's own. Never pass who the user is.
 */
export function setFingerprint(key: string, value: string) {
  active()?.root.fingerprint(key, value)
}

/** Name must be a static operation label, never a request value. */
export async function traceAction<T>(name: string, run: () => Promise<T>): Promise<T> {
  const parent = active()
  if (!parent || !/^[A-Za-z_][A-Za-z0-9._-]{0,95}$/.test(name)) return run()
  // An existing wrapper labels Next's execution instead of creating a second span.
  if (parent.kind === 1 && !parent.endTimeUnixNano && parent.name.startsWith('action:')) {
    parent.name = `action:${name}`
    return run()
  }
  return runSpan(new Span(`action:${name}`, 1, parent), run, true)
}

type Client = { db: string; operation: string; sql?: string } | { rpc: string } | { queue: string }
const selector = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/

/** Use static selectors. For an unsupported SQL driver, pass the parameterized statement in sql, never its arguments. */
export async function traceClient<T>(client: Client, run: () => Promise<T>): Promise<T> {
  const parent = active()
  if (!parent) return run()
  const span = new Span('client', 'queue' in client ? 4 : 3, parent)
  if ('db' in client) {
    if (!selector.test(client.db) || !selector.test(client.operation)) return run()
    manualDatabase(span, client.db, client.operation, client.sql)
  } else if ('queue' in client) {
    if (!selector.test(client.queue)) return run()
    span.text('messaging.system', client.queue)
  } else {
    if (!selector.test(client.rpc)) return run()
    span.text('rpc.system.name', client.rpc)
  }
  return runSpan(span, run)
}

/**
 * Trace a background job, such as a consumed message or a scheduled task. `name` must be
 * static, never an ID or argument. Inside an active request or job it is a step of that one.
 */
export async function traceJob<T>(name: string, run: () => T | Promise<T>): Promise<T> {
  if (!sensor() || typeof name !== 'string' || !/^[A-Za-z0-9_./{}:*$[\]-]{1,128}$/.test(name)) return run()
  const parent = active()
  // Work that merely follows a finished request is a job of its own.
  const span = parent && !parent.endTimeUnixNano ? new Span(`job:${name}`, 1, parent) : new Span('job', 5)
  span.text('ember.job', name)
  return runSpan(span, run)
}
