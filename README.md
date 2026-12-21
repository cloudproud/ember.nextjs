# Ember for Next.js

A sensor for self-hosted Next.js and Vercel Functions. The package bundles the Ember Node.js SDK, so there are **zero npm runtime dependencies**. Node.js diagnostics channels and async context correlate requests, Server Actions and outbound calls. A worker redacts and seals spans before signed delivery to Ember. No tracing provider, native addon, collector, host agent or trace drain.

## Connect

1. Download the prebuilt package with read access to this private GitHub repository:

   ```sh
   mkdir -p vendor
   gh release download v0.6.0 --repo cloudproud/ember.nextjs --pattern cloudproud-ember-nextjs-0.6.0.tgz --dir vendor
   npm install ./vendor/cloudproud-ember-nextjs-0.6.0.tgz
   ```

   Keep the tarball in your **private** service repository for Vercel builds. The tarball needs neither Node SDK repository access nor a private npm registry. Do not preload `@cloudproud/ember-nodejs/register` alongside this adapter.

2. Add `instrumentation.ts` at the project root (or in `src/` if that's where `app/` lives). No `next.config` change is needed. When upgrading from 0.2, remove `@cloudproud/ember-nextjs` from `serverExternalPackages`.

   ```ts
   export { register, onRequestError } from '@cloudproud/ember-nextjs'
   ```

3. Set **server-only** environment variables before starting Next.js, or in your Vercel project settings and redeploy:

   - `EMBER_KEY`: the service's complete `emberkey1_…` connection key. Store it as a secret. The key supplies the edge API URL (default for new keys: `https://edge.lab.ember.cloudproud.io`) and enrollment credential, not the service name. Use an enrollment-key credential on Vercel.
   - `EMBER_SERVICE_NAME`: the Ember service node, e.g. `shop`. Can be omitted when `VERCEL_PROJECT_NAME` already matches the enrolled node.

   Never put the key in `next.config`, a `NEXT_PUBLIC_` variable, source control, or a CLI argument. Use HTTPS for the platform. Restart after key rotation. When upgrading from 0.1, remove both `EMBER_COLLECTOR_*` settings; the old collector bearer is **not** an Ember connection key.

4. Send a request to a dynamic route and check the service instance and trace in Ember. `getStats()` from the package reports spans accepted by the platform, dropped or queued (including in-flight) in this runtime. It returns `undefined` if not registered. Missing or invalid configuration leaves the service running without an active sensor.

**Runtime:** Node.js 22.3+ with worker threads and WebAssembly enabled. Use the Node.js runtime for Vercel routes. This is not a browser or Next.js Edge Runtime sensor. Static assets served entirely by a CDN do not invoke the sensor.

## Upgrading from 0.3

If you already exported `register` and `onRequestError`, keep those exports. Set `EMBER_SERVICE_NAME` if you relied on `OTEL_SERVICE_NAME`. If you used `createEmberProcessor()`, remove it from your provider and call Ember's `register()` separately from `instrumentation.ts`. An existing tracing provider can stay installed for other destinations. Ember neither installs one nor consumes its spans.

## What gets sent

Ember observes Node HTTP requests after registration, including their duration, method and status, and correlates `fetch` (Undici) and Node HTTP/HTTPS calls with the active request. Outbound calls record the peer, method and response status, not the URL path. Valid incoming W3C version 00 `traceparent` IDs are preserved. Ember does not change outgoing headers.

Route templates and the RSC flag depend on Next.js internal match metadata. When unavailable, Ember omits them rather than using a raw URL. `onRequestError` records a category and the framework route template, not the exception. Ember does not collect HTTP bodies, action arguments, cookies, raw URLs or stack traces.

### Server Actions

No action wrappers are required. Ember times actual App Router action executions, including form and JavaScript submissions, and parents their database and outbound HTTP calls beneath them. A POST or `Next-Action` header alone never counts as execution. The label comes from a confirmed server manifest entry when available. It is generic when a lookup is ambiguous or unavailable, including plain form submissions on Next.js 15 with a frozen manifest. Labels are hashed; generated identities can change across builds. Action tracking depends on Next.js internal async stores and may be unavailable on other versions. Calls to ordinary functions outside the action dispatcher are not Server Actions.

Use `traceAction` only to supply a stable, **static** label or when automatic instrumentation isn't available. It labels the active action without creating a duplicate.

```ts
import { traceAction } from '@cloudproud/ember-nextjs/action'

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

Database spans include system, recognized operation, timing, outcome and available peer metadata. For PostgreSQL and MySQL the shared Ember SQL parser normalizes statements up to 8 KiB before enqueue. Oversized or incomplete statements omit the template. The platform sees a keyed template hash and sealed evidence, not readable SQL. Ember does not collect bound parameters, results, MongoDB documents or Redis arguments. Database, peer and connection identifiers are not readable selectors.

For unsupported clients or RPC, `traceClient` accepts static selectors. A manual database span suppresses nested automatic database spans:

```ts
import { traceClient } from '@cloudproud/ember-nextjs/action'

const order = await traceClient({ db: 'postgresql', operation: 'SELECT' }, () => loadOrder(id))
```

The SDK enqueues locally (4 MiB or 8192 spans, including the batch in flight). The worker uses OTLP protobuf only as the local input format for the shared WASM core. It registers with `/v1/instances` and posts only signed, sealed batches to `/v1/capture`. No raw fallback on enrollment or sealing failure. Retries reuse sealed bytes and the idempotency key. When the runtime exposes a request `waitUntil` hook, Ember requests up to four seconds to flush after the response. Queue saturation, short-lived functions and shutdown can lose spans. Nothing is spooled to disk.

## Development

Use Node.js 22.3+, Make, tar, Docker Compose and `gh` authenticated for read access to `cloudproud/ember.nodejs`. Run `npm ci --ignore-scripts` followed by `make test package`. `make sdk` downloads the private release pinned by `config.emberNodeVersion` in `package.json`. The build bundles its framework entry point, including client instrumentation, the delivery worker and the SQL parser. No Rust checkout or public npm publication is involved.

`npm test` runs the local Vercel lifecycle and concurrency test without Docker. `make test` also exercises a **packed production Next.js service** with temporary PostgreSQL, MariaDB, MongoDB and Redis instances. The receiver is local, not a production Ember tenant. Shared driver, privacy and transport tests live in the Node SDK.

To test a matching unpublished SDK, run `make package` in the Node SDK checkout, then pass `NODE_SDK=/absolute/path/to/cloudproud-ember-nodejs-0.2.0.tgz` to `make test package` here. Git installs (`npm install github:cloudproud/ember.nextjs#v0.6.0`) run `prepare` and require these build tools and access to both private repositories, unlike the release tarball.

### CI and releases

Install a read-only GitHub App on `cloudproud/ember.nodejs` with **Contents: read**. Configure the `EMBER_NODEJS_APP_ID` Actions variable and `EMBER_NODEJS_APP_PRIVATE_KEY` secret in `cloudproud/ember.nextjs`. The repository's default token cannot read another private repository. CI mints a temporary token only for the SDK download.

Pull requests test Node.js 24. Main and releases test 22 and 24. Publish the Node release before updating the SDK pin. Bump the adapter version in `package.json` and the lockfile independently, then push the matching `v` tag. The release workflow attaches the tested `.tgz` to the private GitHub release.
