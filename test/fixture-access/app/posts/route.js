import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { bigint, integer, pgTable } from 'drizzle-orm/pg-core'
import { getUser, pool } from '../../session.js'

const posts = pgTable('posts', { id: integer(), userId: bigint('user_id', { mode: 'number' }) })
const users = pgTable('users', { id: bigint({ mode: 'number' }) })

export async function GET() {
  await getUser()
  return Response.json(await drizzle(pool).select({ post: posts.id, author: users.id, by: posts.userId }).from(posts).innerJoin(users, eq(posts.userId, users.id)))
}
