# Ember for Next.js

A standalone sensor for Next.js on self-hosted Linux and Vercel Functions. The SDK registers the service, redacts and seals spans in-process, and signs uploads directly to the Ember v1 edge API. No collector, proxy, host agent or Vercel trace drain.

## Connect

1. Install in your private service repository with an account that can read this repository:

   ```sh
   npm install github:cloudproud/ember.nextjs#v0.2.0
   ```

   Git installs run `prepare` to compile TypeScript. Linux Node-API binaries ship inside the package; no Rust toolchain is required. If the Vercel builder cannot access the private repository, run `npm ci && npm pack` in this SDK checkout and install the tarball from a `vendor/` folder committed to your **private** service repository.

2. In [next.config](https://nextjs.org/docs/app/api-reference/config/next-config-js/serverExternalPackages), add the SDK to `serverExternalPackages` so Node loads the native binding instead of the bundler treating it as JavaScript:

   ```ts
   export default {
     serverExternalPackages: ['@cloudproud/ember-nextjs'],
   }
   ```

   Add `instrumentation.ts` at the project root (or in `src/` if that's where `app/` lives):

   ```ts
   export { register, onRequestError } from '@cloudproud/ember-nextjs'
   ```

3. Set **server-only** environment variables before starting Next.js, or in your Vercel project settings and redeploy:

   - `EMBER_KEY`: the service's complete `emberkey1_…` connection key. Store it as a secret. The key supplies the platform URL and enrollment credential, not the service name. Use an enrollment-key credential on Vercel.
   - `EMBER_SERVICE_NAME`: the Ember service node, e.g. `shop`. Can be omitted when `OTEL_SERVICE_NAME` or, failing that, `VERCEL_PROJECT_NAME` already matches the enrolled node.

   Never put the key in `next.config`, a `NEXT_PUBLIC_` variable, source control, or a CLI argument. Use HTTPS for the platform. Restart after key rotation. When upgrading from 0.1, remove both `EMBER_COLLECTOR_*` settings; the old collector bearer is **not** an Ember connection key.

4. Send a request to a dynamic route and check the service instance and trace in Ember. `getStats()` from the package reports spans accepted by the platform, dropped or queued (including in-flight) in this runtime. It returns `undefined` if not registered. Missing or invalid configuration leaves the service running without an active sensor.

**Runtime:** Node.js 22+ on Linux x64 or ARM64 with glibc 2.34+ (e.g. Debian Bookworm). Use the Node.js runtime for Vercel routes. No browser, Next.js Edge Runtime, Alpine/musl, Windows or macOS sensor. Static assets served entirely by a CDN do not invoke the sensor.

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

The embedded Rust producer enqueues locally (4 MiB or 8192 items), registers with `/v1/instances`, and posts only signed, sealed batches to `/v1/capture`. No raw fallback on enrollment failure. Retries reuse sealed bytes and the idempotency key. `@vercel/otel` runs the flush hook inside `waitUntil`; it waits up to four seconds for outstanding work without delaying the response. Queue saturation, short-lived functions and shutdown can lose spans. Nothing is spooled to disk.

## Development

Run `npm ci && make test` with Node.js 22+ and tar. Tests exercise enrollment, signature verification, sealed batches, re-enrollment, overload, Vercel's request lifecycle and a packed production Next.js App Router fixture. The test receiver is local, not a hosted Vercel deployment or production Ember tenant.

Maintainers: `make native EMBER_DIR=/path/to/ember-v1` rebuilds both packaged addons in Docker from the shared `edge-transport` and `proto` crates (Ember v1 revision `03d785993ce0768d9d68a8e633c6e51b1ba55a3978261e63b672cc17c337e52e`). `make lock` refreshes the native dependency lock when upgrading the shared crates. Rebuild and test before tagging a release.
