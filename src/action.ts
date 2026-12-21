import { active, sensor, Span, traceClient as clientSpan } from '@cloudproud/ember-nodejs/framework'

/** Name must be a static operation label, never a request value. */
export async function traceAction<T>(name: string, run: () => Promise<T>): Promise<T> {
  const parent = active()
  if (!parent || !/^[A-Za-z_][A-Za-z0-9._-]{0,95}$/.test(name)) return run()
  // An existing wrapper labels Next's execution instead of creating a second span.
  if (parent.kind === 1 && parent.name.startsWith('action:')) {
    parent.name = `action:${name}`
    return run()
  }
  const span = new Span(`action:${name}`, 1, parent)
  const { context, queue } = sensor()!
  try {
    return await context.run(span, run)
  } finally {
    // Redirects and notFound also throw. Next reports failures through onRequestError.
    span.finish(queue)
  }
}

type Client = { db: string; operation: string } | { rpc: string }

/** Record a database or RPC call with static selectors. Never pass a query or arguments. */
export function traceClient<T>(client: Client, run: () => Promise<T>): Promise<T> {
  return clientSpan(client, run)
}
