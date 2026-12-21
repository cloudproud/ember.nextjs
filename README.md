# Ember for Next.js

A standalone sensor for self-hosted Next.js and Vercel Functions. A Node.js worker uses the same WebAssembly core as the Go SDK to redact and seal spans before signed delivery to Ember. No native addon, collector, host agent or Vercel trace drain.

## Connect

1. Install in your private service repository with an account that can read this repository:

   ```sh
   npm install github:cloudproud/ember.nextjs#v0.3.0
   ```

   Git installs run `prepare` to bundle the SDK. No Rust toolchain is required. If the Vercel builder cannot access the private repository, run `npm ci && npm pack` in this SDK checkout and install the tarball from a `vendor/` folder committed to your **private** service repository.

2. Add `instrumentation.ts` at the project root (or in `src/` if that's where `app/` lives). No `next.config` change is needed. When upgrading from 0.2, remove `@cloudproud/ember-nextjs` from `serverExternalPackages`.

   ```ts
   export { register, onRequestError } from '@cloudproud/ember-nextjs'
   ```

3. Set **server-only** environment variables before starting Next.js, or in your Vercel project settings and redeploy:

   - `EMBER_KEY`: the service's complete `emberkey1_…` connection key. Store it as a secret. The key supplies the platform URL and enrollment credential, not the service name. Use an enrollment-key credential on Vercel.
   - `EMBER_SERVICE_NAME`: the Ember service node, e.g. `shop`. Can be omitted when `OTEL_SERVICE_NAME` or, failing that, `VERCEL_PROJECT_NAME` already matches the enrolled node.

   Never put the key in `next.config`, a `NEXT_PUBLIC_` variable, source control, or a CLI argument. Use HTTPS for the platform. Restart after key rotation. When upgrading from 0.1, remove both `EMBER_COLLECTOR_*` settings; the old collector bearer is **not** an Ember connection key.

4. Send a request to a dynamic route and check the service instance and trace in Ember. `getStats()` from the package reports spans accepted by the platform, dropped or queued (including in-flight) in this runtime. It returns `undefined` if not registered. Missing or invalid configuration leaves the service running without an active sensor.

**Runtime:** Node.js 22.2+ with worker threads and WebAssembly enabled. Use the Node.js runtime for Vercel routes. This is not a browser or Next.js Edge Runtime sensor. Static assets served entirely by a CDN do not invoke the sensor.

## Already using OpenTelemetry?

Keep one provider. Append `createEmberProcessor()` to your existing processor list when it returns a processor. For example, to keep `@vercel/otel`'s automatic destinations:

```ts
import { registerOTel } from '@vercel/otel'
import { createEmberProcessor } from '@cloudproud/ember-nextjs'
export { onRequestError } from '@cloudproud/ember-nextjs'

export function register() {
  const ember = createEmberProcessor()
  registerOTel({ spanProcessors: ember ? ['auto', ember] : ['auto'] })
}
```

Use `ember.stats()` in this mode. If you have an error hook, call Ember's hook alongside it. Other processors receive the original spans and have their own privacy policies.

## What gets sent

The SDK selects trace and parent IDs, timing, status, HTTP method and route template, framework span types, RSC flag when present, client peer and database/RPC operation selectors from recorded spans. It does not instrument database drivers itself. Framework errors produce a category span under the active trace, not an exception payload. No bodies, arguments, cookies, headers, raw URLs, SQL text, stack traces or arbitrary span labels are copied. Only put structural labels in route templates, service names and selectors. Never put customer values there.

To distinguish Server Actions on the same route, wrap the work inside an action with a **static** label. This adds an internal child span, not a separate HTTP route. Without this optional helper, framework spans still work.

```ts
import { traceAction } from '@cloudproud/ember-nextjs/action'

export async function saveOrder(form: FormData) {
  'use server'
  return traceAction('saveOrder', () => saveValidatedOrder(form))
}
```

The SDK enqueues locally (4 MiB or 8192 spans, including the batch in flight). The worker registers with `/v1/instances` and posts only signed, sealed batches to `/v1/capture`. No raw fallback on enrollment or sealing failure. Retries reuse sealed bytes and the idempotency key. `@vercel/otel` runs the flush hook inside `waitUntil`; it waits up to four seconds for outstanding work without delaying the response. Queue saturation, short-lived functions and shutdown can lose spans. Nothing is spooled to disk.

## Development

Run `npm ci && make test` with Node.js 22.2+ and tar. Tests exercise enrollment, signature verification, sealed batches, re-enrollment, overload, Vercel's request lifecycle and a packed production Next.js App Router fixture. The test receiver is local, not a hosted Vercel deployment or production Ember tenant.

Maintainers: `make core EMBER_DIR=/path/to/ember-v1` runs the Go SDK's `wasm` target and refreshes the checked-in WASM and protobuf descriptors together. Use a matching Ember checkout with the Rust `wasm32-wasip1` target. Rebuild and test before tagging a release.
