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

Route templates and the RSC flag depend on Next.js internal match metadata. An error or not-found page keeps the template of the route that led to it; requests that match no route, or that middleware answers, have none. When unavailable, Ember omits them rather than using a raw URL. `onRequestError` records a category and the framework route template, not the exception. Ember does not collect HTTP bodies, action arguments, cookies, raw URLs or stack traces. It does record the [address](#client-addresses) a request came from. Query field names, types and sizes are sent only in the HTTP events below.

### HTTP events

On by default. Ember sends one HTTP event per answered request beside its span, so it can also learn the structure of requests, response sizes, statuses and unmatched requests. An event holds exactly this:

- a generated event ID, the start time, and the trace and span ID of the request's span;
- the method with the route template the span reports, and whether the request was unmatched. A 405, or a 404 without a route, is unmatched; without a route its route is sent as `/{unmatched}`, never the path;
- the address the request came from, unless you [turn that off](#client-addresses);
- the response status and the number of body bytes the service sent, after its own compression;
- unless the request was unmatched, its structure:
  - the names of the route's parameters, each with its type;
  - the names of the query fields in the order received, each with its type. At most 64 fields within the first 8 KiB;
  - the body's format (JSON, form, multipart or other) and size as the request headers declare them. The body is never read, and a chunked body has neither.

A type is one of the words `empty`, `boolean`, `number`, `uuid`, `string` and, for a catch-all parameter, `list`. It replaces the value: `/orders/[id]` requested as `/orders/42?q=shoes&page=2` sends `id` as `number`, `q` as `string` and `page` as `number`.

Query field names are readable in Ember, so never put personal data or secrets in them. Names that don't look like a field name are sent as `{other}`: those with other characters than letters, digits and `_ $ . : - [ ]`, longer than 64, with five digits in a row, or that look like a generated key. So is text without `=`, such as `?text`. Next.js's own query fields (`_rsc`, `nxtP…`, `nxtI…`) are left out.

An event never holds a URL, path or query value, header, cookie, request or response body, request ID or user.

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

Events follow Ember's operation standard 1.0 with structural capture: an operation is the method and the route template, and no value of the request is sent.

Route parameters come from the same internal match metadata as the route template and are left out when Next.js doesn't provide them. An event doesn't tell a React Server Components response from an HTML one; the span does.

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

- A rule is `span.` and an attribute name, without regard to case. `*` matches any characters, `!` keeps what it matches, and the last matching rule wins. In a map or array, a rule can name the field: `span.app.config.value`, `span.app.items[].value`.
- Rules for other parts, such as `query.q`, `header.referer` or `body.credential.value`, are valid too, so all your services can share one `EMBER_REDACT`. `query.q` and `path.id` replace the type of that field with `[redacted]`; rules for headers and body fields change nothing here, because this SDK never sends those.
- The attributes worth a rule are `span.db.query.template`, `span.db.namespace`, `span.db.connection.id`, `span.server.address` and `span.server.port`. Redacted addresses and database names look the same to Ember, so it can no longer tell those peers apart. Routes, methods, job names, database and RPC selectors, statuses and sizes always stay readable, also in HTTP events.
- Values under these names are redacted without any rule: names containing `pass`, `pwd`, `secret`, `token`, `apikey`, `api_key`, `api-key`, `authorization`, `cookie`, `session`, `credential`, `signature`, `jwt`, `csrf`, `xsrf`, `cvv`, `x-auth` or `x_auth`, private, access, signing and encryption keys, and the words `otp`, `totp`, `cvc` and `sig`. Keep one with `!` and its name, such as `!span.app.session.kind`. Any other name, including a generic `value`, needs a rule of its own.
- Secrets inside a value go too: the password in a URL, `token=…` in a query or connection string, and secret fields of JSON in a string. A secret in free text without its name before it needs a rule for the attribute holding it.
- SQL templates hold no quoted literals, numbers or comments, so the password in `ALTER USER shop PASSWORD '…'` is never sent. Unquoted words stay unless they are set under a secret name: `abc` stays in `SET app.color = abc`, not in `SET app.token = abc`. Quote such values or bind them as parameters, or remove all templates with `span.db.query.template`.
- Routes, job names and labels are never redacted, so keep secrets out of them. A route is sent as its template: `/reset/[token]`, not the token.
- The identity key replaces `enduser.id` and `user.id` with the HMAC-SHA256 of `user:VALUE`, and client addresses such as `client.address` and `network.peer.address` with that of `address:VALUE`. Of these the SDK itself records only `client.address`; the address in an HTTP event is replaced the same way. Ember never receives the key, and a new key makes every identity new.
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

Database spans include system, recognized operation, timing, outcome and available peer metadata, including unix sockets. A failed `pg` or pooled `mysql2` connection attempt is a failed database span. For PostgreSQL and MySQL the shared Ember SQL parser normalizes statements up to 8 KiB before enqueue. Oversized or incomplete statements omit the template. The platform sees a keyed template hash and sealed evidence, not readable SQL. Ember does not collect bound parameters, results, MongoDB documents or Redis arguments. Database, peer and connection identifiers are not readable selectors.

For unsupported clients, RPC or queue publishes (`{ queue: 'kafka' }`), `traceClient` accepts static selectors. A manual database span suppresses nested automatic database spans:

```ts
import { traceClient } from '@cloudproud/ember.nextjs/action'

const order = await traceClient({ db: 'postgresql', operation: 'SELECT' }, () => loadOrder(id))
```

The SDK enqueues locally (4 MiB or 8192 spans and events, including the batch in flight). The worker uses OTLP protobuf only as the local input format for the shared WASM core. It registers with `/v1/instances` and posts only signed, sealed batches to `/v1/capture`. No raw fallback on enrollment or sealing failure. Retries reuse sealed bytes and the idempotency key. When the runtime exposes a request `waitUntil` hook, Ember requests up to four seconds to flush after the response. Queue saturation, short-lived functions and shutdown can lose spans. Nothing is spooled to disk.

## Development

Run `npm ci && make lint test` with Node.js 22.3+, tar and Docker Compose. The production Next.js fixture starts temporary PostgreSQL, MariaDB, MongoDB and Redis instances. `npm test` runs the driver, privacy, transport and Vercel lifecycle tests without Docker. The test receiver is local, not a hosted Vercel deployment or production Ember tenant.

The checked-in WASM producer, SQL parser and protobuf descriptors come from the [Ember runtime](https://github.com/cloudproud/ember.runtime/releases) pinned by `runtime.version` and `runtime.sha256`. To update them, run `make runtime-update VERSION=vX.Y.Z` with Cosign installed, then `make core`, and commit the pins and inputs together. `make check-runtime` fails when they differ. Set `RUNTIME_SOURCE` to the absolute path of a local release directory to use its files instead of downloading them.

Pushing a `vX.Y.Z` tag that matches `package.json` publishes to npm once the tests pass, then creates the GitHub release with the same tarball and `SHA256SUMS`. npm trusts the `release.yml` workflow of this repository, so there is no token to store.
