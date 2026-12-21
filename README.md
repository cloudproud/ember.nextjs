# Ember for Next.js

One server-side package for self-hosted Next.js and Vercel Functions on Node.js 22+. Uses Next.js instrumentation and `@vercel/otel`. No `next.config` plugin, native addon, browser code or Vercel trace drain. Tested against the Next.js 16 App Router. Edge Runtime is not part of this compatibility claim.

## Connect

1. Install from the private repository with an account that has read access:

   ```sh
   npm install github:cloudproud/ember.nextjs#v0.1.0
   ```

   Git installs run `prepare` to compile TypeScript. If the Vercel builder cannot access the repository, run `npm ci && npm pack` in the SDK checkout and install the resulting tarball from a `vendor/` folder committed to your **private** service repository. No npm registry publication is required.

2. Add `instrumentation.ts` at the project root (or in `src/` if that's where `app/` lives):

   ```ts
   export { register, onRequestError } from '@cloudproud/ember-nextjs'
   ```

3. Configure the following **server-only** environment variables before starting Next.js, or in your Vercel project's environment settings and redeploy. Never prefix them with `NEXT_PUBLIC_`.

   | Variable | Self-hosted | Vercel |
   | --- | --- | --- |
   | `EMBER_COLLECTOR_TOKEN` | Collector's local bearer token, without `Bearer ` | Same, stored as a sensitive variable |
   | `EMBER_COLLECTOR_URL` | Defaults to the loopback OTLP/HTTP listener on port 4318, path `/v1/traces` | Full HTTPS endpoint, e.g. `https://telemetry.example.com/v1/traces` |
   | `EMBER_SERVICE_NAME` | Optional service label; defaults to `OTEL_SERVICE_NAME`, `VERCEL_PROJECT_NAME`, then `nextjs` | Same |

Use a separate Ember collector listener and random token per service. The collector's enrollment determines the Ember node, not the label. Only the collector gets the Ember connection key. For example, from an Ember v1 checkout with `edge/collector`, using a newly provisioned `shop` service:

```sh
make -C edge/collector build
umask 077
mkdir -p data/collector
openssl rand -hex 32 > data/collector/shop.token
target/release/ember-collector --node shop --key-file /run/secrets/shop.key \
  --token-file data/collector/shop.token
```

Use the contents of `shop.token` as `EMBER_COLLECTOR_TOKEN`. For remote deployments, put an HTTPS reverse proxy you control in front of the collector, forwarding POST and Authorization without redirects or request logging. Never expose the plaintext listener or point the SDK at the Ember platform. The collector hashes and seals the trace before upload.

Send a dynamic request. `getStats()` from the package reports accepted, dropped and queued spans in the current runtime (`undefined` if not registered). Acceptance means the collector queued the spans, not that Ember has stored them. Without configuration the SDK stays inactive. Invalid configuration disables export with a generic warning.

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

Use `ember.stats()` in this mode. If you have an error hook, call Ember's hook alongside it. The standalone setup sends only to Ember; other processors have their own privacy policies and receive the original spans.

## What gets sent

The SDK projects recorded spans into OTLP/HTTP JSON: trace and parent IDs, timing, status, HTTP method and route template, framework span types, RSC flag when present, client peer and database/RPC operation selectors from existing instrumentation. It does not instrument database drivers itself. Framework errors produce a category span under the active trace, not an exception payload. No bodies, arguments, cookies, headers, raw URLs, SQL text, stack traces or arbitrary span labels are copied. Only put structural labels in route templates, service names and selectors. Never put customer values there.

To distinguish Server Actions on the same route, wrap the work inside an action with a **static** label. This adds an internal child span, not a separate HTTP route. Without this optional helper, framework spans still work.

```ts
import { traceAction } from '@cloudproud/ember-nextjs/action'

export async function saveOrder(form: FormData) {
  'use server'
  return traceAction('saveOrder', () => saveValidatedOrder(form))
}
```

The processor queues up to 512 spans plus one batch in flight. It flushes after 500 ms or on provider flush, including Vercel's request `waitUntil` via `@vercel/otel`. Network requests time out after two seconds. Rejections, overload and interrupted functions can drop spans; no disk spool or retries. Ember never waits for delivery on the request path.

## Development

With Node 22.19+ or 24.5+, OpenSSL and tar: `npm ci`, `npm test`, `npm run test:next`. The last command builds and starts a production Next.js fixture using the packed SDK. Set `TEST_COLLECTOR_URL` and `TEST_COLLECTOR_TOKEN` to additionally verify acceptance by a disposable Ember collector. The Vercel test exercises HTTPS and the request-context lifecycle locally, not a hosted deployment.
