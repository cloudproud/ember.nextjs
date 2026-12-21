# Ember for Next.js

A standalone sensor for self-hosted Next.js and Vercel Functions with **zero npm runtime dependencies**. Node.js diagnostics channels and async context correlate requests, Server Actions and outbound calls. A worker uses the same WebAssembly core as the Go SDK to redact and seal spans before signed delivery to Ember. No tracing provider, native addon, collector, host agent or trace drain.

## Connect

1. Install in your private service repository with an account that can read this repository:

   ```sh
   npm install github:cloudproud/ember.nextjs#v0.4.0
   ```

   Git installs run `prepare` to bundle the SDK. No Rust toolchain is required. If the Vercel builder cannot access the private repository, run `npm ci && npm pack` in this SDK checkout and install the tarball from a `vendor/` folder committed to your **private** service repository.

2. Add `instrumentation.ts` at the project root (or in `src/` if that's where `app/` lives). No `next.config` change is needed. When upgrading from 0.2, remove `@cloudproud/ember-nextjs` from `serverExternalPackages`.

   ```ts
   export { register, onRequestError } from '@cloudproud/ember-nextjs'
   ```

3. Set **server-only** environment variables before starting Next.js, or in your Vercel project settings and redeploy:

   - `EMBER_KEY`: the service's complete `emberkey1_…` connection key. Store it as a secret. The key supplies the platform URL and enrollment credential, not the service name. Use an enrollment-key credential on Vercel.
   - `EMBER_SERVICE_NAME`: the Ember service node, e.g. `shop`. Can be omitted when `VERCEL_PROJECT_NAME` already matches the enrolled node.

   Never put the key in `next.config`, a `NEXT_PUBLIC_` variable, source control, or a CLI argument. Use HTTPS for the platform. Restart after key rotation. When upgrading from 0.1, remove both `EMBER_COLLECTOR_*` settings; the old collector bearer is **not** an Ember connection key.

4. Send a request to a dynamic route and check the service instance and trace in Ember. `getStats()` from the package reports spans accepted by the platform, dropped or queued (including in-flight) in this runtime. It returns `undefined` if not registered. Missing or invalid configuration leaves the service running without an active sensor.

**Runtime:** Node.js 22.2+ with worker threads and WebAssembly enabled. Use the Node.js runtime for Vercel routes. This is not a browser or Next.js Edge Runtime sensor. Static assets served entirely by a CDN do not invoke the sensor.

## Upgrading from 0.3

If you already exported `register` and `onRequestError`, keep those exports. Set `EMBER_SERVICE_NAME` if you relied on `OTEL_SERVICE_NAME`. If you used `createEmberProcessor()`, remove it from your provider and call Ember's `register()` separately from `instrumentation.ts`. An existing tracing provider can stay installed for other destinations. Ember neither installs one nor consumes its spans.

## What gets sent

Ember observes Node HTTP requests after registration, including their duration, method and status, and correlates `fetch` (Undici) and Node HTTP/HTTPS calls with the active request. Outbound calls record the peer, method and response status, not the URL path. Valid incoming W3C version 00 `traceparent` IDs are preserved. Ember does not change outgoing headers.

Route templates and the RSC flag depend on Next.js internal match metadata. When unavailable, Ember omits them rather than using a raw URL. `onRequestError` records a category and the framework route template, not the exception. There are no automatic framework-internal rendering spans or third-party driver spans. No bodies, arguments, cookies, raw URLs, SQL text or stack traces are copied. Only use structural labels for service names, actions and selectors.

To distinguish Server Actions on the same route, wrap the work inside an action with a **static** label. This adds an internal child span, not a separate HTTP route. Without this optional helper, the HTTP request is still captured.

```ts
import { traceAction } from '@cloudproud/ember-nextjs/action'

export async function saveOrder(form: FormData) {
  'use server'
  return traceAction('saveOrder', () => saveValidatedOrder(form))
}
```

Wrap database or RPC calls explicitly when you need operation-level detail. Use `{ rpc: 'grpc' }` for an RPC system or static database selectors as below:

```ts
import { traceClient } from '@cloudproud/ember-nextjs/action'

const order = await traceClient({ db: 'postgresql', operation: 'SELECT' }, () => loadOrder(id))
```

The SDK enqueues locally (4 MiB or 8192 spans, including the batch in flight). The worker uses OTLP protobuf only as the local input format for the shared WASM core. It registers with `/v1/instances` and posts only signed, sealed batches to `/v1/capture`. No raw fallback on enrollment or sealing failure. Retries reuse sealed bytes and the idempotency key. When the runtime exposes a request `waitUntil` hook, Ember requests up to four seconds to flush after the response. Queue saturation, short-lived functions and shutdown can lose spans. Nothing is spooled to disk.

## Development

Run `npm ci && make test` with Node.js 22.2+ and tar. Tests exercise enrollment, signature verification, sealed batches, re-enrollment, overload, Vercel's request lifecycle and a packed production Next.js App Router fixture. The test receiver is local, not a hosted Vercel deployment or production Ember tenant.

Maintainers: `make core EMBER_DIR=/path/to/ember-v1` runs the Go SDK's `wasm` target and refreshes the checked-in WASM and protobuf descriptors together. Use a matching Ember checkout with the Rust `wasm32-wasip1` target. Rebuild and test before tagging a release.
