import { once } from 'node:events'
import { createServer } from 'node:http'
import { getStats, onRequestError, register } from '@cloudproud/ember.nextjs'
import { startDatabase } from '../dist/database.js'

register({ http: true })
const secret = 'synthetic-secret'
const listen = async handler => {
  const server = createServer(handler).listen(0, '127.0.0.1')
  await once(server, 'listening')
  return `http://127.0.0.1:${server.address().port}`
}
const credentials = {
  method: 'POST',
  headers: {
    authorization: `Bearer ${secret}`, cookie: `session=${secret}`, 'x-api-key': secret,
    referer: `https://shop.example/?token=${secret}`, 'content-type': 'application/json',
  },
  body: JSON.stringify({ user: { password: secret }, credentials: [{ value: secret }] }),
}
const upstream = await listen((req, res) => req.resume().on('end', () => res.end(secret)))
const shop = await listen(async (req, res) => {
  req[Symbol.for('NextInternalRequestMeta')] = { match: { definition: { pathname: '/reset/[token]' } } }
  for await (const _ of req);
  startDatabase({ system: 'postgresql', sql: `ALTER USER shop PASSWORD '${secret}'`, host: 'db.internal', database: 'orders' })(false)
  await (await fetch(`${upstream}/hook/${secret}?token=${secret}`, credentials)).text()
  onRequestError(new Error(secret), { path: `/reset/${secret}`, headers: { cookie: secret } }, { routeType: 'route', routePath: '/reset/[token]' })
  res.writeHead(200, { 'set-cookie': `session=${secret}` }).end(secret)
})
await (await fetch(`${shop}/reset/${secret}?signature=${secret}`, credentials)).text()
// Two requests, an event for the one with a route, a query, an outbound call and an error.
while (getStats().accepted + getStats().dropped < 6) await new Promise(resolve => setTimeout(resolve, 20))
console.log(JSON.stringify(getStats()))
process.exit()
