import { subscribe } from 'node:diagnostics_channel'
import { attempt } from './access.js'
import { insideDriver, startDatabase } from './database.js'
import { instrumentDocument } from './document-drivers.js'
import { active } from './span.js'
import { instrumentSql } from './sql-drivers.js'
import { noteStatement } from './statements.js'

interface Notification {
  query?: string
  values?: unknown
  command?: string
  database?: string
  serverAddress?: string
  serverPort?: number
  result?: unknown
}

// The notification has the rows without their columns. An object holds one of two columns with the same name, which only a
// statement about several tables is likely to have, and then nothing says whose it is.
function columnsOf(sql: string, result: unknown) {
  const row: unknown = Array.isArray(result) ? result[0] : undefined
  if (!row || Array.isArray(row) || /\bjoin\b|\bfrom\s+[^\s,()]+(?:\s+(?:as\s+)?[^\s,()]+)?\s*,/i.test(sql)) return
  return Object.keys(row).map(name => ({ name }))
}

function observeChannel(channel: string, mysql: boolean) {
  const pending = new WeakMap<object, (failed: boolean, result?: unknown) => void>()
  const execute = channel === 'mysql2:execute'
  subscribe(`tracing:${channel}:start`, message => {
    if (insideDriver()) return
    const event = message as Notification
    try {
      if (!mysql && (!event.command || /^(auth|hello|client|info|select|readonly|cluster|sentinel|asking|quit)$/i.test(event.command))) return
      const access = active()?.root.access
      const finish = startDatabase({
        system: mysql ? 'mysql' : 'redis', sql: mysql ? event.query : undefined,
        operation: mysql ? undefined : event.command, host: event.serverAddress, port: event.serverPort,
        database: mysql ? event.database : undefined,
      })
      const sql = mysql && event.query
      // query() has written the values into the text by now.
      const note = finish && access && sql && noteStatement(access, true, { sql, values: execute ? event.values : undefined })
      if (finish) pending.set(event, (failed, result) => {
        finish(failed, result)
        if (!failed && note) attempt(() => note(result, columnsOf(sql, result)))
      })
    } catch { /* a bad notification must not propagate into the driver */ }
  })
  function end(message: unknown, failed: boolean) {
    const finish = pending.get(message as object)
    if (!finish) return
    pending.delete(message as object)
    finish(failed, mysql && !failed ? (message as Notification).result : undefined)
  }
  subscribe(`tracing:${channel}:error`, event => end(event, true))
  subscribe(`tracing:${channel}:asyncStart`, event => end(event, false))
}

export function observeDatabases(load: NodeJS.Require) {
  const drivers = new Map([
    ['pg', instrumentSql], ['mysql2', instrumentSql], ['mysql2/promise', instrumentSql],
    ['mongodb', instrumentDocument], ['ioredis', instrumentDocument],
  ])
  // Use the service's own module instances, never SDK copies. Also cover a
  // nested ORM dependency loaded later from a different node_modules tree.
  for (const [name, instrument] of drivers) {
    try { instrument(name, load(name)) } catch { /* optional driver absent or incompatible */ }
  }
  subscribe('tracing:module.require:end', event => {
    const { id, result } = event as { id: string; result: unknown }
    const instrument = drivers.get(id)
    if (instrument && result) {
      try { instrument(id, result) } catch { /* unsupported driver version */ }
    }
  })
  if (process.env.NEXT_RUNTIME !== 'nodejs') return
  observeChannel('mysql2:query', true)
  observeChannel('mysql2:execute', true)
  observeChannel('ioredis:command', false)
}
