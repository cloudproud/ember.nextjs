import { traceClient } from '@cloudproud/ember.nextjs/action'
import pg from 'pg'
import { PrismaPg } from '@prisma/adapter-pg'
import mysql from 'mysql2/promise'
import { MongoClient } from 'mongodb'
import Redis from 'ioredis'

export default function Page() {
  async function save(form) {
    'use server'
    const client = new pg.Client(process.env.TEST_PG)
    await client.connect()
    try {
      const { rows } = await traceClient({ db: 'postgresql', operation: 'SELECT' }, () =>
        client.query('SELECT $1::text AS result', [form.get('order')]))
      await fetch(process.env.INVENTORY_URL, { method: 'POST', body: rows[0].result })
    } finally {
      await client.end()
    }
  }
  async function lookup() {
    'use server'
    const adapter = await new PrismaPg(process.env.TEST_PG).connect()
    try {
      await adapter.queryRaw({ sql: "SELECT 'private-value' AS result", args: [], argTypes: [] })
    } finally {
      await adapter.dispose()
    }
    const sql = await mysql.createConnection(process.env.TEST_MYSQL)
    try {
      await sql.execute('SELECT ? AS result', ['private-value'])
    } finally {
      await sql.end()
    }
    const mongo = new MongoClient(process.env.TEST_MONGO)
    try {
      await mongo.db('shop').collection('orders').findOne({ email: 'private-value' })
    } finally {
      await mongo.close()
    }
    const redis = new Redis(process.env.TEST_REDIS)
    try {
      await redis.get('private-value')
    } finally {
      redis.disconnect()
    }
    return 'looked up'
  }
  async function fail() {
    'use server'
    throw new Error('Rejected order')
  }
  return <><form action={save}><input name="order" /><button>Save</button></form>
    <form action={lookup}><button>Lookup</button></form>
    <form action={fail}><button>Fail</button></form></>
}
