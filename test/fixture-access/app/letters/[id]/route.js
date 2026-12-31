import { claim } from '@cloudproud/ember.nextjs/action'
import { getUser, pool } from '../../../session.js'

export async function GET(_request, { params }) {
  const user = await getUser()
  const { rows: [letter] } = await pool.query('SELECT * FROM letters WHERE id = $1', [(await params).id])
  claim('view-letter', letter.doctor_id === user?.id, 'letters')
  const answer = Response.json(letter)
  delete letter.id
  return answer
}
