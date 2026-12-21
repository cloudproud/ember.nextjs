import type { AsyncLocalStorage } from 'node:async_hooks'
import { active, sensor, Span } from '@cloudproud/ember-nodejs/framework'

interface ActionScope { isAction?: boolean; isAppRoute?: boolean }
interface WorkUnit { type: string; phase?: string }
interface Reference { exportedName?: string }
const manifests = Symbol.for('next.server.manifests')
const actionManifests = Symbol.for('next.server.action-manifests')
const runtime = globalThis as typeof globalThis & {
  [key in typeof manifests | typeof actionManifests]?: { serverActionsManifest?: { node: Record<string, Reference> } }
}

const candidates = new WeakMap<Span, string>()
const referenceId = /^[a-f0-9]{40,64}$/

// Next 15 freezes the manifest. A fetch action's header is only a lookup
// candidate: it must match a manifest entry AND reach actual action execution.
export function rememberAction(root: Span, header: string | string[] | undefined) {
  if (typeof header === 'string' && referenceId.test(header)) candidates.set(root, header)
}

function labelFor(reference: Reference, key: string) {
  const name = reference.exportedName
  return name && /^[A-Za-z_][\w.-]{0,95}$/.test(name) && name !== 'default' ? name : key
}

function confirmedLabel(root: Span) {
  const key = candidates.get(root)
  const refs = (runtime[manifests] ?? runtime[actionManifests])?.serverActionsManifest?.node
  return key && refs && Object.hasOwn(refs, key) ? labelFor(refs[key], key) : undefined
}

// Next resolves progressive-enhancement forms through the server manifest.
// Observe successful lookups without ever reading form fields or bound args.
function trackReferences(actions: AsyncLocalStorage<ActionScope>) {
  const labels = new WeakMap<ActionScope, string | null>()
  const observed = new WeakSet<object>()
  const run = actions.run.bind(actions)
  actions.run = function <R, A extends unknown[]>(scope: ActionScope, callback: (...args: A) => R, ...args: A) {
    if (scope?.isAction && !scope.isAppRoute && active()) {
      const manifest = (runtime[manifests] ?? runtime[actionManifests])?.serverActionsManifest
      if (manifest?.node && !observed.has(manifest.node) && Object.getOwnPropertyDescriptor(manifest, 'node')?.writable) {
        const refs = new Proxy(manifest.node, {
          get(target, key, receiver) {
            const reference = Reflect.get(target, key, receiver)
            if (reference && typeof key === 'string' && referenceId.test(key)) {
              const store = actions.getStore()
              if (store?.isAction && !store.isAppRoute) {
                const label = labelFor(reference, key)
                const previous = labels.get(store)
                // A submission may resolve additional bound references. Do not
                // guess which one was called when the lookup is ambiguous.
                labels.set(store, previous === undefined || previous === label ? label : null)
              }
            }
            return reference
          },
        })
        observed.add(refs)
        manifest.node = refs
      }
    }
    return run(scope, callback, ...args)
  }
  return labels
}

function isFailure(error: unknown) {
  // Next implements redirect(), notFound() etc. by throwing control signals.
  const digest = error instanceof Error && Object.getOwnPropertyDescriptor(error, 'digest')?.value
  return typeof digest !== 'string' || !/^(NEXT_REDIRECT|NEXT_HTTP_ERROR_FALLBACK);/.test(digest)
}

export function observeActions(load: NodeJS.Require) {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return
  // Deliberately target only Next's own stores, not AsyncLocalStorage.prototype.
  // Unrecognized framework versions retain ordinary request capture.
  try {
    const actions: AsyncLocalStorage<ActionScope> = load('next/dist/server/app-render/action-async-storage.external.js').actionAsyncStorage
    const units: AsyncLocalStorage<WorkUnit> = load('next/dist/server/app-render/work-unit-async-storage.external.js').workUnitAsyncStorage
    if (!actions?.run || !units?.run) return
    const labels = trackReferences(actions)
    const executed = new WeakSet<ActionScope>()
    const run = units.run.bind(units)
    units.run = function <R, A extends unknown[]>(unit: WorkUnit, callback: (...args: A) => R, ...args: A) {
      const action = unit?.type === 'request' && unit.phase === 'action' && !args.length ? actions.getStore() : undefined
      const parent = action?.isAction && !action.isAppRoute && !executed.has(action) ? active() : undefined
      if (!action || !parent) return run(unit, callback, ...args)
      executed.add(action)
      const span = new Span(`action:${confirmedLabel(parent) ?? labels.get(action) ?? 'server'}`, 1, parent)
      const { queue, context } = sensor()!
      try {
        const result = context.run(span, () => run(unit, callback, ...args))
        if (result instanceof Promise) result.then(() => span.finish(queue), error => span.finish(queue, isFailure(error)))
        else span.finish(queue)
        return result
      } catch (error) {
        span.finish(queue, isFailure(error))
        throw error
      }
    }
  } catch { /* Next's private stores are optional and version-specific. */ }
}
