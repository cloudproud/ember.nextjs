import mysql from 'mysql2/promise'
import { getUser, pool } from '../../session.js'

export const dynamic = 'force-dynamic'

export default async function Page() {
  const user = await getUser()
  const connection = await mysql.createConnection(process.env.TEST_MYSQL)
  let drafts
  try {
    [drafts] = await connection.query('SELECT id, doctor_id, state FROM memos WHERE doctor_id = ?', [user.id])
    await connection.execute('UPDATE memos SET state = ? WHERE id = ?', ['seen', drafts[0].id])
    await connection.query('SELECT a.id, b.id FROM memos a JOIN memos b ON a.id = b.id')
  } finally {
    await connection.end()
  }
  async function sign() {
    'use server'
    await getUser()
    await pool.query('UPDATE letters SET state = $1 WHERE id = $2', ['signed', 1])
  }
  return <form action={sign}><p>{drafts.length} drafts</p><button>Sign</button></form>
}
