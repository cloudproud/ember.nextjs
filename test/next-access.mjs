import { test } from 'node:test'
import assert from 'node:assert/strict'
import mysql from 'mysql2/promise'
import pg from 'pg'
import { build, start } from './app.mjs'
import { databases } from './databases.mjs'
import { edge } from './edge.mjs'
import { checkEvents } from './standard.mjs'

// Nothing of these may leave the process.
const key = '018e8a56-45dd-78e1-b18b-c3d41584c76c'
const [doctor, other] = ['730155501', '730155502']
const secrets = [key, doctor, other, 'private-value', 'hunter2', 'concept', 'signed']

async function fill({ postgres, mysql: mariadb }) {
  const client = new pg.Client(postgres)
  await client.connect()
  await client.query(`create table users (id bigint, role text, practice_id uuid, password text);
    create table posts (id int, user_id bigint);
    insert into posts values (3, ${doctor});
    create table letters (id int, doctor_id bigint, practice_id uuid, state text, body text);
    insert into users values (${doctor}, 'doctor', '${key}', 'hunter2'), (${other}, 'doctor', '${key}', 'hunter2');
    insert into letters values (1, ${doctor}, '${key}', 'concept', 'private-value')`)
  await client.end()
  const maria = await mysql.createConnection(mariadb)
  await maria.query('create table memos (id int, doctor_id bigint, state varchar(20))')
  await maria.query('insert into memos values ?', [[[1, doctor, 'concept'], [2, other, 'concept']]])
  await maria.end()
}

const touched = access => access.touched.map(({ did, kind, count, columns, given }) => [did, kind, Number(count), columns.slice(0, given), columns.slice(given)])
/** The columns of the person that the first record's `name` is the same as. */
function same({ who }, { columns, cells, same }, name) {
  const places = same[cells[columns.indexOf(name)] - 1]
  return who.filter((_, place) => places >> place & 1).map(trait => trait.name)
}

test('packed Next.js: route handlers, pages and server actions say who gets which records', { timeout: 240000 }, async t => {
  const cwd = build('fixture-access')
  const urls = await databases(t)
  await fill(urls)
  const platform = await edge(t)
  const base = await start(t, cwd, { TEST_PG: urls.postgres, TEST_MYSQL: urls.mysql, EMBER_KEY: platform.key })
  const ask = async (path, user, options) => {
    const response = await fetch(base + path, { ...options, headers: { ...options?.headers, ...user && { cookie: `user=${user}` } } })
    assert.equal(response.status, 200, path)
    return response.text()
  }
  assert.equal(JSON.parse(await ask('/letters/1', doctor)).body, 'private-value')
  await Promise.all([ask('/letters/1', other), ask('/letters/1')])
  const page = await ask('/drafts', doctor)
  const form = new FormData()
  form.set(page.match(/name="(\$ACTION_ID_[^"]+)"/)[1], '')
  await ask('/drafts', doctor, { method: 'POST', headers: { origin: base }, body: form })
  assert.deepEqual(JSON.parse(await ask('/posts', doctor)), [{ post: 3, author: Number(doctor), by: Number(doctor) }])
  for (let i = 0; platform.observations.length < 6 && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(platform.observations.length, 6)

  // Only the person's id is in the encrypted evidence, once: it is the event's principal.
  const events = platform.openedEvents.map((text, i) => text.replace(platform.sentEvents[i].principal || ' ', ''))
  for (const text of [...platform.bodies.map(body => body.toString('latin1')), ...events, ...platform.opened]) {
    for (const secret of secrets) assert.ok(!text.includes(secret), secret)
  }
  for (const event of platform.sentEvents) assert.equal(event.access, undefined)
  checkEvents(t, platform.sentEvents)

  const [own, second, third, drafts, sign, posts] = platform.observations
  const [nobody, foreign] = second.access ? [third, second] : [second, third]
  assert.deepEqual([nobody.access, nobody.principalHash], [null, ''])
  assert.ok(own.principalHash && own.principalHash !== foreign.principalHash && own.principalHash === drafts.principalHash)
  assert.deepEqual(own.access.who.map(trait => trait.name), ['id', 'role', 'practice_id'])
  const letter = ['DID_READ', 'letters', 1, [], ['id', 'doctor_id', 'practice_id', 'state', 'body']]
  for (const [{ access }, whose, allowed] of [[own, ['id'], true], [foreign, [], false]]) {
    assert.deepEqual(touched(access).slice(1), [letter])
    assert.deepEqual(same(access, access.touched[1], 'doctor_id'), whose)
    assert.deepEqual(same(access, access.touched[1], 'practice_id'), ['practice_id'])
    assert.deepEqual(access.claims, [{ name: 'view-letter', allowed, kind: 'letters' }])
    assert.equal(access.partial, false)
  }
  // A join of Drizzle: each column by its own table, also two with one name.
  const joined = posts.access.touched.find(({ kind }) => kind === 'posts')
  assert.deepEqual([joined.columns, joined.count, posts.access.partial], [['id', 'users_id', 'user_id'], '1', false])
  assert.deepEqual(same(posts.access, joined, 'users_id'), ['id'])
  // Next.js bundles mysql2, which then only shows rows: of a join they could be anybody's.
  const memos = drafts.access.touched.filter(({ kind }) => kind === 'memos')
  assert.deepEqual(touched({ touched: memos }), [
    ['DID_READ', 'memos', 3, [], ['id', 'doctor_id', 'state']],
    ['DID_CHANGED', 'memos', 1, ['state'], ['id', 'doctor_id', 'state']],
  ])
  assert.deepEqual(same(drafts.access, memos[0], 'doctor_id'), ['id'])
  assert.equal(drafts.access.partial, true)
  assert.deepEqual(touched(sign.access).find(([did, kind]) => did === 'DID_CHANGED' && kind === 'letters'), ['DID_CHANGED', 'letters', 1, ['state'], ['id']])
})
