# Ember for Next.js

A standalone sensor for self-hosted Next.js and Vercel Functions with **zero npm runtime dependencies**. Node.js diagnostics channels and async context correlate requests, Server Actions and outbound calls. A worker uses the same WebAssembly core as the Go SDK to redact and seal spans before signed delivery to Ember. No tracing provider, native addon, collector, host agent or trace drain.

## Connect

1. Install in your service with its own package manager, such as npm, pnpm, yarn or bun:

   ```sh
   npm install @cloudproud/ember.nextjs
   ```

   The package is prebuilt: installing needs no Git, SSH key or build script, in Docker images neither.

2. Add `instrumentation.ts` at the project root (or in `src/` if that's where `app/` lives). No `next.config` change is needed. When upgrading from 0.2, remove `@cloudproud/ember-nextjs` from `serverExternalPackages`.

   ```ts
   export { register, onRequestError } from '@cloudproud/ember.nextjs'
   ```

3. Set **server-only** environment variables before starting Next.js, or in your Vercel project settings and redeploy:

   - `EMBER_KEY`: the service's complete `emberkey1_…` connection key. Store it as a secret. The key supplies the platform URL and enrollment credential, not the service name. Use an enrollment-key credential on Vercel.
   - `EMBER_SERVICE_NAME`: the Ember service node, e.g. `shop`. Can be omitted when `VERCEL_PROJECT_NAME` already matches the enrolled node.
   - `EMBER_API_URL` (optional): an absolute `https` URL of the Ember edge API, e.g. `https://edge.lab.ember.cloudproud.io`. Replaces the key's platform URL; the credential stays in the key. Empty uses the key's URL. To set it in code, export `export function register() { emberRegister({ apiUrl: 'https://…' }) }` with `import { register as emberRegister } from '@cloudproud/ember.nextjs'`; the `apiUrl` option beats the variable. An invalid URL leaves the sensor inactive.

   Never put the key in `next.config`, a `NEXT_PUBLIC_` variable, source control, or a CLI argument. Use HTTPS for the platform. Restart after key rotation. When upgrading from 0.1, remove both `EMBER_COLLECTOR_*` settings; the old collector bearer is **not** an Ember connection key.

4. Send a request to a dynamic route and check the service instance and trace in Ember. `getStats()` from the package reports spans and HTTP events accepted by the platform, dropped or queued (including in-flight) in this runtime. It returns `undefined` if not registered. The log has `[Ember] Connected as "shop".` once the platform accepted the instance. Missing or invalid configuration logs another `[Ember]` line and leaves the service running without an active sensor.

**Runtime:** Node.js 22.3+ with worker threads and WebAssembly enabled. Tested with Next.js 15 and 16. Use the Node.js runtime for Vercel routes. This is not a browser or Next.js Edge Runtime sensor. In the Edge Runtime, such as in `middleware.ts`, the package does nothing: requests pass, and `traceClient` and the other calls just run your code. Static assets served entirely by a CDN do not invoke the sensor.

## Upgrading from 0.14

Ember now also knows **a role, a company or a relative that is in a table of its own**. Give the SDK the database `id` used in those lookups. See [Who may do what](#who-may-do-what).

- **What is new in what leaves your process:** a keyed hash of each number above 0 and each key together with the person's ID, and what a lookup by that ID asked for that found nothing. No value leaves.
- **What it needs:** a platform with runtime 0.11.0 or later, so upgrade the SDK after the platform. An older platform refuses what this version sends.

## Upgrading from 0.13

The SDK now also reads **which records your database gives and changes for whoever is signed in**, so Ember can find a request in which somebody gets a record that isn't theirs. See [Who may do what](#who-may-do-what) for what it reads and what leaves your process.

- **What it needs:** a call to `setPerson` where your application loads its session; HTTP events on; and a platform with runtime 0.10.0 or later, so upgrade the SDK after the platform. An older platform refuses what this version sends.
- **Without that call nothing changes.** With it, the ID of the person also goes along as the user of the request: Ember reads a keyed hash of it, and it is in the encrypted evidence.
- **To switch it off,** set `EMBER_ACCESS=0` or call `emberRegister({ access: false })`.
- Statements that run through `prepare()` of `mysql2` now have a database span too, as other statements do.

## Upgrading from 0.11

Each HTTP event now also says **the path of a request that no route matched**, what the client's software shows of itself (its user agent and the order of its header names) and how long the request took. Ember uses these to notice a scan of paths that don't exist and a client that changes its address. The platform has to support them, so upgrade the SDK after the platform. If a mistyped address in your service can hold personal data or a secret, set `EMBER_UNMATCHED_PATHS=0` before you upgrade. See [The client's software](#the-clients-software) for the other opt-out.

## Upgrading from 0.10

The SDK now sends the address each request comes from, on its span and its HTTP event. Ember reads only a keyed hash of it. Before you upgrade, set `EMBER_TRUSTED_PROXIES` if a load balancer or CDN is in front of Next.js, or `EMBER_CLIENT_ADDRESS=0` to keep sending no address. See [Client addresses](#client-addresses).

## Upgrading from 0.9

HTTP events are now on by default, so each answered request sends one event beside its span. They hold more than the opt-in events of 0.9 did: the names and types of route parameters and query fields, and the declared format and size of the request body. See [HTTP events](#http-events). To keep sending spans only, set `EMBER_HTTP_EVENTS=0` or pass `http: false`. A service that already turned events off stays off. `EMBER_HTTP_EVENTS=1` and `http: true` still work but are no longer needed.

## Upgrading from 0.6.0

Up to 0.6.0 this package was `@cloudproud/ember-nextjs`, installed from GitHub. Uninstall it, install `@cloudproud/ember.nextjs` and change the name in your imports.

## Upgrading from 0.3

If you already exported `register` and `onRequestError`, keep those exports. Set `EMBER_SERVICE_NAME` if you relied on `OTEL_SERVICE_NAME`. If you used `createEmberProcessor()`, remove it from your provider and call Ember's `register()` separately from `instrumentation.ts`. An existing tracing provider can stay installed for other destinations. Ember neither installs one nor consumes its spans.

## What gets sent

Ember observes Node HTTP requests after registration, including their duration, method and status, and correlates `fetch` (Undici) and Node HTTP/HTTPS calls with the active request. Outbound calls record the peer, method and response status, not the URL path. Work that starts within five seconds after the response, such as `after()`, still belongs to its request. Valid incoming W3C version 00 `traceparent` IDs are preserved. Ember does not change outgoing headers.

Route templates and the RSC flag depend on Next.js internal match metadata. An error or not-found page keeps the template of the route that led to it; requests that match no route, or that middleware answers, have none. When unavailable, Ember omits them rather than using a raw URL. `onRequestError` records a category and the framework route template, not the exception. Ember does not collect HTTP bodies, action arguments, cookies, raw URLs or stack traces. It does record the [address](#client-addresses) a request came from and [the client's software](#the-clients-software). Query field names, types and sizes are sent only in the HTTP events below.

### HTTP events

On by default. Ember sends one HTTP event per answered request beside its span, so it can also learn the structure of requests, response sizes, statuses and unmatched requests. An event holds exactly this:

- a generated event ID, the start time and duration, and the trace and span ID of the request's span;
- the method with the route template the span reports, and whether the request was unmatched. A 405, or a 404 without a route, is unmatched; without a route the [path](#paths-without-a-route) is sent;
- the address the request came from, unless you [turn that off](#client-addresses);
- [what the client's software shows of itself](#the-clients-software);
- after a call to `setPerson`, on a matched route: the ID of that person and [what the database gave and changed for them](#who-may-do-what);
- the response status and the number of body bytes the service sent, after its own compression;
- unless the request was unmatched, its structure:
  - the names of the route's parameters, each with its type;
  - the names of the query fields in the order received, each with its type. At most 64 fields within the first 8 KiB;
  - the body's format (JSON, form, multipart or other) and size as the request headers declare them. The body is never read, and a chunked body has neither.

A type is one of the words `empty`, `boolean`, `number`, `uuid`, `string` and, for a catch-all parameter, `list`. It replaces the value: `/orders/[id]` requested as `/orders/42?q=shoes&page=2` sends `id` as `number`, `q` as `string` and `page` as `number`.

Query field names are readable in Ember, so never put personal data or secrets in them. Names that don't look like a field name are sent as `{other}`: those with other characters than letters, digits and `_ $ . : - [ ]`, longer than 64, with five digits in a row, or that look like a generated key. So is text without `=`, such as `?text`. Next.js's own query fields (`_rsc`, `nxtP…`, `nxtI…`) are left out.

An event never holds a query string, the value of a path or query parameter, a cookie, a request or response body or a request ID. It names a user only as [described below](#who-may-do-what). Of the headers it holds the user agent and the names, not the other values.

To send spans only, set `EMBER_HTTP_EVENTS=0` or pass `http: false`:

```ts
import { register as emberRegister } from '@cloudproud/ember.nextjs'

export function register() {
  emberRegister({ http: false })
}
```

The `http` option wins over the variable. Unset, empty, `1` and `true` mean on; any other value means off.

These requests send no event:

- requests aborted before a response;
- requests without a known route that end in another status than 404 or 405, such as those that middleware answers and static assets;
- requests a CDN or the Edge Runtime answers.

Events follow Ember's operation standard 1.0 with structural capture: an operation is the method and the route template, or the path when no route matched, and no value of a query, path parameter or body is sent. The ID of whoever is signed in is the only value that comes on top of that.

Route parameters come from the same internal match metadata as the route template and are left out when Next.js doesn't provide them. An event doesn't tell a React Server Components response from an HTML one; the span does.

#### Paths without a route

A request that no route matches is named by its path, because a scan shows only in the paths it tries: `/.env`, `/backup.zip`, `/wp-admin`. It is the path the client asked for, decoded, without the query and at most 1024 bytes, also behind a `basePath`, a locale or a rewrite. **Ember stores it in readable form**, with parts that look like identifiers replaced, and never learns it as normal. No redaction rule applies to it.

If a mistyped address in your service can hold personal data or a secret, set `EMBER_UNMATCHED_PATHS=0` or call `emberRegister({ unmatchedPaths: false })`; the option wins. These requests are then all sent as `/{unmatched}`, and such a scan stays unseen. Unset, empty, `1` and `true` send the path, any other value doesn't.

### Client addresses

On by default. Ember notices a caller that asks far too much of your service, such as a scan or password guessing, by the address its requests come from. The SDK sends that address as `client.address` on the request's span and with its HTTP event.

- **What Ember can read:** a hash of the address under your tenant's key, equal for equal addresses, and on the span also its length and shape, such as `9.9.9.9`. The address itself leaves your process only inside the encrypted evidence, which people with the right permission can reveal for a recorded investigation. There are few enough IPv4 addresses to try them all with the tenant's key, so set an [identity key](#redact-values) if Ember must not be able to find the address: hash and evidence then hold only your HMAC of it.
- **Which address:** the other end of the connection. Anyone can write `X-Forwarded-For`, so the SDK ignores it unless the connection comes from a proxy you trust. Behind a load balancer or CDN, name their networks, or all requests seem to come from the proxy:

  ```sh
  EMBER_TRUSTED_PROXIES="10.0.0.0/8, fd00::/8"
  ```

  The SDK then reads `Forwarded`, else `X-Forwarded-For`, from the nearest hop back to the first address outside these networks. A hop that is no address ends the search at the last one read. Name only proxies that set or append to these headers themselves.
- **No address** is sent when there is none to trust: on a unix socket, and on Vercel and AWS Lambda, whose functions see only a launcher on their own machine. There the SDK never sends the launcher's address, and forwarding headers count only if you name the launcher's address as a trusted proxy.

| `register` option | Environment | |
|---|---|---|
| `trustedProxies` | `EMBER_TRUSTED_PROXIES` | Networks or single addresses, separated by commas, or an array of them. None by default. With an invalid one the SDK logs that and stays inactive. |
| `clientAddress` | `EMBER_CLIENT_ADDRESS` | `false`, or any value but empty, `1` and `true`, sends no address at all. |

An option beats its variable: `emberRegister({ trustedProxies: ['10.0.0.0/8'] })`. A redaction rule `span.client.address` hides the address on spans only, so use the opt-out to send none.

### The client's software

On by default. A scanner can change its address with every request, but often keeps its software. The SDK sends what that shows of itself as separate pairs, in the HTTP event and on the request's span, also when events are off. It describes software, not a person: many people share one browser.

| Pair | On the span | |
|---|---|---|
| `http.user_agent` | `user_agent.original` | The `User-Agent` header. |
| `http.headers` | `ember.fingerprint.http.headers` | The names of the request's headers in the order received, never their values. Left out are names that differ between requests of one client, such as `cookie` and `referer`, and those that proxies add, such as `x-…`. |
| `tls.ja4` | `ember.fingerprint.tls.ja4` | The [JA4](https://github.com/FoxIO-LLC/ja4) digest of the client's TLS handshake, when a proxy in front of the service sends one. |

- **What Ember can read:** a hash of each value under your tenant's key, and on the span also its length and shape. The value itself leaves your process only inside the encrypted evidence.
- **JA4:** Node.js doesn't show the handshake. Name the header in which your proxy sends the digest with `EMBER_JA4_HEADER` or `emberRegister({ ja4Header })`; there is none by default. The SDK reads it only from a [trusted proxy](#client-addresses), and the proxy must overwrite what a client sends under that name.
- **Vercel and AWS Lambda:** `http.headers` is not sent. Vercel gives a function the headers in another order each time, and Lambda gets them as a JSON object. Vercel sends the JA4 digest as `x-vercel-ja4-digest`; it counts only if you also name the launcher's address as a trusted proxy.
- **Your own:** add or replace a pair of the current request with a value that names software, never a user:

  ```js
  import { setFingerprint } from '@cloudproud/ember.nextjs/action'

  setFingerprint('app.version', version)
  ```

  A key is 1 to 64 lowercase letters, digits or `._-`, a value at most 1024 bytes. Anything else is ignored. The last value of a key wins, and a request holds at most 32 pairs. Set it before the response is complete.

To send none of this, redact it. The first rule is for events, the other two are for spans:

```sh
EMBER_REDACT="fingerprint, span.user_agent.original, span.ember.fingerprint.*"
```

### Who may do what

Ember finds requests in which somebody reads or changes a record that is not theirs to touch. For that the SDK compares two things below your own checks: which records your code looked for, got or changed in a request, and who asked. On by default.

```ts
import { claim, recordStatement, setPerson } from '@cloudproud/ember.nextjs/action'

setPerson(user)                              // the signed-in user, as your database or session has them
claim('update-order', allowed, 'orders')     // optional: what your own check said, about which table
```

**Who asked.** Next.js doesn't know who is signed in, so your code has to say it. Do that in one place: the function that loads the session, which your pages, route handlers and server actions all call. `cache` from React keeps it to one load per page.

With [Auth.js](https://authjs.dev), whose `session.user` has an `id` and a `role` only if your `session` callback adds them:

```ts
// lib/session.ts
import { cache } from 'react'
import { setPerson } from '@cloudproud/ember.nextjs/action'
import { auth } from '@/auth'

export const getSession = cache(async () => {
  const session = await auth()
  setPerson(session?.user)
  return session
})
```

With [Better Auth](https://www.better-auth.com):

```ts
export const getSession = cache(async () => {
  const session = await auth.api.getSession({ headers: await headers() })
  setPerson(session && { ...session.user, organization_id: session.session.activeOrganizationId })
  return session
})
```

With [Clerk](https://clerk.com):

```ts
export const getSession = cache(async () => {
  const session = await auth()
  setPerson(session.userId ? { id: session.userId, organization_id: session.orgId, role: session.orgRole } : null)
  return session
})
```

A session says little: mostly an ID and a name. Ember finds more when you pass the row of the user from your own database, with their role and the organization or customer they belong to. In the Edge Runtime, such as in `middleware.ts`, these calls do nothing, so don't rely on a call there.

**For roles, companies or relatives in other tables**, pass the database ID as `id`, for example `setPerson({ id: user.userId, role: user.role })`. Use the positive integer or key (such as a UUID) your queries use. A login claim such as `sub` can identify the principal but doesn't stand in for the database column. What your code looks up by `id` counts in later requests too. From 0.15.1 the SDK keeps `id` even when it comes last in a wide row.

The last call wins, and `setPerson(null)` forgets. The SDK takes the plain values an object holds itself: text, numbers and booleans. It never runs a getter or a method. Of a Sequelize model it takes `dataValues`, of a Mongoose document `_doc`. The ID is the first of `id`, `_id`, `sub`, `userId`, `user_id` and `uid` that is a number or text. An `ObjectId` is neither, so pass `setPerson({ id: String(user._id), role: user.role })`. Without an ID nothing is sent.

**What the SDK reads:** the SQL text, the values you bind, how many rows a statement gave or changed, and the first 12 rows, as `pg` and `mysql2` hand them to your code. ORMs on top of these, such as Drizzle, Sequelize and Prisma with a driver adapter, need nothing more. It never runs a query, fetches a row or reads a stream of its own. Only `SELECT`, `INSERT`, `REPLACE`, `UPDATE`, `DELETE` and `WITH` count. At most 64 statements and 64 KiB count per request; of the statements at most 48 are reads, so that later changes still fit. Longer texts, dates, amounts in decimals, binary data and JSON are only noted as being there.

**What stays in your process:** every value of a record and every value you bind. They go to the SDK's worker thread, where Ember's core makes names, forms and hashes of them and throws them away. The encrypted evidence does not have them either. Nothing is kept after the response is finished.

**What leaves your process:** names of tables and columns, how many records, what a lookup by the person's ID asked for that found nothing, the form of a value (such as a number, a word or a UUID), which columns match which columns of the person, and keyed hashes of record IDs, of short words such as `draft`, of numbers from -9 to 9 and of the person's own columns, which are the same for everybody. Every number above 0 and every key also gives a keyed hash together with the person's ID. By it Ember sees that this person meets the same thing again, such as the company they work for; for another person that thing has another hash. The names of your claims are readable. One value goes further, **the ID of the person**: it is the user of the request in Ember, which reads a keyed hash of it, and it is in the encrypted evidence. Set an [identity key](#redact-values) and both hold only your HMAC of it. The hashes of columns are then made of your HMAC of the value too.

| `register` option | Environment | |
|---|---|---|
| `access` | `EMBER_ACCESS` | `false`, or any value but empty, `1` and `true`, switches all of this off, the ID of the person included. |
| `frameworkTables` | `EMBER_FRAMEWORK_TABLES` | Tables your framework keeps for itself, separated by commas, or an array of them. Statements about them are left out. `session` and `sessions` by default; your list replaces these. Names must match exactly, without regard to case. |

An option beats its variable. To leave out a column, add `access.TABLE.COLUMN` to your [redaction rules](#redact-values), or `access.who.COLUMN` for a column of the person. Of a record Ember then only sees whether there is a value, of a lookup only that it asked for one, and the person's column is left out. The person's own record needs its own rule: `access.users.email` doesn't reach it. A column of a joined table is shown as `TABLE_COLUMN`, but a rule names it by its own table. Columns with a secret name, such as `password` or `api_key`, are left out without a rule.

```sh
EMBER_REDACT="access.patients.diagnosis, access.who.email"
```

**Another database driver.** For a driver the SDK doesn't see, such as `better-sqlite3`, `postgres` or `node:sqlite`, tell it what ran:

```js
const rows = db.prepare('SELECT * FROM orders WHERE id = ?').all(id)
recordStatement('SELECT * FROM orders WHERE id = ?', { values: [id], rows })
```

`values` is an array for `?` and `$1`, or an object for `:name`. `count` is how many rows were returned or changed, by default the number of `rows`. Leave `rows` out when two columns have the same name: an object holds only one of them, and nothing says which. Set `mysql: true` for the dialect of MySQL and MariaDB.

Not observed are:

- MongoDB and Redis, Prisma's own engine without a driver adapter, `pg.native`, and drivers you don't report yourself;
- the rows of streams and cursors, `nestTables` of `mysql2`, and rows as objects with two columns of the same name, as a join with `SELECT *` gives: an object holds only the last of them. Rows as arrays hold both, so joins of Drizzle and of Prisma's driver adapters are read. The statement itself counts;
- what a `UNION` gives beyond how many rows, and what comes from an expression or a query among the tables;
- which records a statement that starts with `WITH` gives. It is read only to find secret and redacted columns under another name;
- procedures, triggers and what your service reads from a cache;
- which records `WHERE id = ANY($1)` names, unless the statement returns them;
- a join, and rows as arrays, on a `mysql2` that Next.js bundled: these rows are left out, because that `mysql2` doesn't tell their columns. List `mysql2` in `serverExternalPackages` to have them;
- jobs, requests without a known route, and everything when [HTTP events](#http-events) are off.

### Redact values

The SDK can replace values with `[redacted]` in your process, before anything is hashed or sealed. Attribute names stay.

| `register` option | Environment | |
|---|---|---|
| `redact` | `EMBER_REDACT` | Rules separated by commas or whitespace, or an array of them: at most 128 rules of 256 bytes. |
| `identityKey` | `EMBER_IDENTITY_KEY` or `EMBER_IDENTITY_KEY_FILE` | Your secret HMAC key of 32 to 1024 bytes, without surrounding whitespace. Set only one of the variables. |

An option beats its environment variables. To set one in code, call `emberRegister({ redact: ['span.db.*'] })` as shown for `apiUrl` above. Keep the key in a server-only secret, never in `next.config` or a `NEXT_PUBLIC_` variable.

```sh
EMBER_REDACT="span.db.*, !span.db.connection.id, span.server.address"
```

- A rule is `span.` and an attribute name, `fingerprint.` and the key of a pair in an event, or `access.` with a [table and column](#who-may-do-what), without regard to case. `*` matches any characters, `!` keeps what it matches, and the last matching rule wins. In a map or array, a rule can name the field: `span.app.config.value`, `span.app.items[].value`.
- Rules for other parts, such as `query.q`, `header.referer` or `body.credential.value`, are valid too, so all your services can share one `EMBER_REDACT`. `query.q` and `path.id` replace the type of that field with `[redacted]`; rules for headers and body fields change nothing here, because this SDK never sends those.
- The attributes worth a rule are `span.db.query.template`, `span.db.namespace`, `span.db.connection.id`, `span.server.address` and `span.server.port`. Redacted addresses and database names look the same to Ember, so it can no longer tell those peers apart. Routes, paths without a route, methods, job names, database and RPC selectors, statuses and sizes always stay readable, also in HTTP events.
- Values under these names are redacted without any rule: names containing `pass`, `pwd`, `secret`, `token`, `apikey`, `api_key`, `api-key`, `authorization`, `cookie`, `session`, `credential`, `signature`, `jwt`, `csrf`, `xsrf`, `cvv`, `x-auth` or `x_auth`, private, access, signing and encryption keys, and the words `otp`, `totp`, `cvc` and `sig`. Keep one with `!` and its name, such as `!span.app.session.kind`. Any other name, including a generic `value`, needs a rule of its own.
- Secrets inside a value go too: the password in a URL, `token=…` in a query or connection string, and secret fields of JSON in a string. A secret in free text without its name before it needs a rule for the attribute holding it.
- SQL templates hold no quoted literals, numbers or comments, so the password in `ALTER USER shop PASSWORD '…'` is never sent. Unquoted words stay unless they are set under a secret name: `abc` stays in `SET app.color = abc`, not in `SET app.token = abc`. Quote such values or bind them as parameters, or remove all templates with `span.db.query.template`.
- Routes, paths without a route, job names and labels are never redacted, so keep secrets out of them. A route is sent as its template: `/reset/[token]`, not the token.
- The identity key replaces `enduser.id` and `user.id` with the HMAC-SHA256 of `user:VALUE`, and client addresses such as `client.address` and `network.peer.address` with that of `address:VALUE`. Of these the SDK itself records only `client.address`. In an HTTP event the address and the ID of [whoever is signed in](#who-may-do-what) are replaced the same way. Ember never receives the key, and a new key makes every identity new.
- With invalid rules, an unusable key or an unreadable key file the SDK sends no spans or events, logs which setting it could not apply and stays inactive until a restart. The service keeps working.

### Background jobs

Work outside a request, including what `instrumentation.ts` starts, has no trace until you name it. Wrap a queue consumer, scheduled task or command:

```js
import { traceJob } from '@cloudproud/ember.nextjs/action'

await traceJob('orders:close', () => closeOrders())
```

Its database, HTTP and `traceClient` calls attach to the job as they do to a request, and an exception marks it failed and is rethrown. Within an active request or job it becomes a step of that one. The name is readable in Ember: use a **static** label of 1 to 128 letters, digits or `_./{}:*$[]-`, never an ID or argument. With any other name the work runs untraced. Queue libraries are not instrumented automatically.

### Server Actions

No action wrappers are required. Ember times actual App Router action executions, including form and JavaScript submissions, and parents their database and outbound HTTP calls beneath them. A POST or `Next-Action` header alone never counts as execution. The label comes from a confirmed server manifest entry when available. It is generic when a lookup is ambiguous or unavailable, including plain form submissions on Next.js 15 with a frozen manifest. Labels are readable in Ember, with parts that look like identifiers replaced; generated identities can change across builds. Action tracking depends on Next.js internal async stores and may be unavailable on other versions. Calls to ordinary functions outside the action dispatcher are not Server Actions.

Use `traceAction` only to supply a stable, **static** label or when automatic instrumentation isn't available. It labels the active action without creating a duplicate.

```ts
import { traceAction } from '@cloudproud/ember.nextjs/action'

export async function saveOrder(form: FormData) {
  'use server'
  return traceAction('saveOrder', () => saveValidatedOrder(form))
}
```

### Databases

Ember automatically observes supported drivers under an active request. It uses the service's own installed drivers, not SDK dependencies.

- PostgreSQL `pg` 8, including pools and Prisma's `@prisma/adapter-pg` through `pg`. MySQL and MariaDB `mysql2` 3 query and execute calls.
- MongoDB `mongodb` 7 collection operations and initial cursor execution (not every fetched batch). Redis `ioredis` 5 commands.
- ORMs are covered only through a supported instrumented driver, not a separate engine or HTTP database proxy. Private bundled copies may not expose their methods; recent `mysql2` and `ioredis` versions also publish Node diagnostics. Older bundled drivers may require `serverExternalPackages`.

Database spans include system, recognized operation, timing, outcome and available peer metadata, including unix sockets. A failed `pg` or pooled `mysql2` connection attempt is a failed database span. For PostgreSQL and MySQL the shared Ember SQL parser normalizes statements up to 8 KiB before enqueue. Oversized or incomplete statements omit the template. The platform sees a keyed template hash and sealed evidence, not readable SQL. Bound parameters and results are read only to see [who may do what](#who-may-do-what), and no value of them is sent. MongoDB documents and Redis arguments are not read. Database, peer and connection identifiers are not readable selectors.

Use static selectors for RPC and queue calls, such as `traceClient({ rpc: 'grpc' }, () => loadOrder(id))` and `traceClient({ queue: 'kafka' }, () => publish(order))`.

For `pg` and `mysql2`, use the automatic spans. In an investigation, look for `db.query.template` and the available database and peer attributes. When the driver supplies a count, `db.response.returned_rows` tells you how many rows a SELECT returned and `db.response.affected_rows` how many rows a write affected. No contents of a row are sent. To remove templates or counts before sealing, set `EMBER_REDACT=span.db.query.template,span.db.response.*`.

If you already wrap a call in `traceClient`, the first SQL query with the same system and operation adds its details to the wrapper. Other SQL queries get separate spans. For a driver the SDK can't observe, pass the parameterized statement as `sql` and bind values only in your driver call:

```js
import { traceClient } from '@cloudproud/ember.nextjs/action'

export function loadOrder(client, id) {
  const sql = 'SELECT status FROM orders WHERE id = $1'
  return traceClient({ db: 'postgresql', operation: 'SELECT', sql }, () => client.query(sql, [id]))
}
```

Use `postgresql`, `mysql` or `mariadb` and a static operation matching the SQL command. Without a driver hook or `sql`, the span has only the selectors, timing and outcome. The SDK sends a normalized template, never the original statement as a fallback. Identifiers remain in the template, so keep secrets out of table and column names.

The SDK enqueues locally (4 MiB or 8192 spans and events, including the batch in flight). The worker uses OTLP protobuf only as the local input format for the shared WASM core. It registers with `/v1/instances` and posts only signed, sealed batches to `/v1/capture`. No raw fallback on enrollment or sealing failure. Retries reuse sealed bytes and the idempotency key. When the runtime exposes a request `waitUntil` hook, Ember requests up to four seconds to flush after the response. Queue saturation, short-lived functions and shutdown can lose spans. Nothing is spooled to disk.

## Development

Run `npm ci && make lint test` with Node.js 22.3+, tar and Docker Compose. The production Next.js fixture starts temporary PostgreSQL, MariaDB, MongoDB and Redis instances. `npm test` runs the driver, privacy, transport and Vercel lifecycle tests, with a PostgreSQL and a MariaDB in Docker. The test receiver is local, not a hosted Vercel deployment or production Ember tenant.

The checked-in WASM producer, SQL parser and protobuf descriptors come from the [Ember runtime](https://github.com/cloudproud/ember.runtime/releases) pinned by `runtime.version` and `runtime.sha256`. To update them, run `make runtime-update VERSION=vX.Y.Z` with Cosign installed, then `make core`, and commit the pins and inputs together. `make check-runtime` fails when they differ. Set `RUNTIME_SOURCE` to the absolute path of a local release directory to use its files instead of downloading them.

Pushing a `vX.Y.Z` tag that matches `package.json` publishes to npm once the tests pass, then creates the GitHub release with the same tarball and `SHA256SUMS`. npm trusts the `release.yml` workflow of this repository, so there is no token to store.
