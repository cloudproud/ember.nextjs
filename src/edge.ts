// Next.js loads instrumentation, and what middleware imports, in its Edge Runtime too. That has no Node.js modules, so
// package.json gives it this file, which may import only types: nothing is traced there and the service's own work runs.
import type * as actions from './action.js'
import type * as sensor from './index.js'

export const register: typeof sensor.register = () => {}
export const getStats: typeof sensor.getStats = () => undefined
export const onRequestError: typeof sensor.onRequestError = () => {}

export const setFingerprint: typeof actions.setFingerprint = () => {}
export const setPerson: typeof actions.setPerson = () => {}
export const claim: typeof actions.claim = () => {}
export const recordStatement: typeof actions.recordStatement = () => {}
export const traceAction: typeof actions.traceAction = async (_name, run) => run()
export const traceClient: typeof actions.traceClient = async (_client, run) => run()
export const traceJob: typeof actions.traceJob = async (_name, run) => run()

// Does not compile when an entry point exports something that is missing here.
type None<T extends never> = T
export type Missing = None<Exclude<keyof typeof actions | keyof typeof sensor, keyof typeof import('./edge.js')>>
