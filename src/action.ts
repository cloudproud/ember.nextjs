import { active, sensor, Span } from './span.js'

async function runSpan<T>(span: Span, run: () => Promise<T>): Promise<T> {
  const { queue, context } = sensor()!
  let failed = false
  try {
    return await context.run(span, run)
  } catch (error) {
    // Redirects and notFound also throw in Server Actions. Only Next knows
    // which throws are failures; report those through onRequestError instead.
    failed = span.kind !== 1
    throw error
  } finally {
    span.finish(queue, failed)
  }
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
  return runSpan(new Span(`action:${name}`, 1, parent), run)
}

type Client = { db: string; operation: string } | { rpc: string } | { queue: string }
const selector = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/

/** Record a database call, RPC or queue publish with static selectors. Never pass a query or arguments. */
export async function traceClient<T>(client: Client, run: () => Promise<T>): Promise<T> {
  const parent = active()
  if (!parent) return run()
  const span = new Span('client', 'queue' in client ? 4 : 3, parent)
  if ('db' in client) {
    if (!selector.test(client.db) || !selector.test(client.operation)) return run()
    span.text('db.system.name', client.db)
    span.text('db.operation.name', client.operation)
  } else if ('queue' in client) {
    if (!selector.test(client.queue)) return run()
    span.text('messaging.system', client.queue)
  } else {
    if (!selector.test(client.rpc)) return run()
    span.text('rpc.system.name', client.rpc)
  }
  return runSpan(span, run)
}
