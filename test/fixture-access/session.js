import { cache } from 'react'
import { cookies } from 'next/headers'
import pg from 'pg'
import { setPerson } from '@cloudproud/ember.nextjs/action'

export const pool = globalThis.pool ??= new pg.Pool({ connectionString: process.env.TEST_PG })
// The test removes its database before it stops this server.
pool.on('error', () => {})

// The one place where the session is loaded, for pages, route handlers and server actions.
export const getUser = cache(async () => {
  const id = (await cookies()).get('user')?.value
  const user = id ? (await pool.query('SELECT * FROM users WHERE id = $1', [id])).rows[0] : null
  setPerson(user)
  return user
})
