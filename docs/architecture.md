# Architecture

`api-proxy` is one Cloudflare Worker in front of OpenAI, Anthropic, Google Gemini and OpenRouter. It serves HTTP, WebSocket upgrades and the admin dashboard. [learnings/](learnings/) keeps the evidence and reasons behind the choices below. [`_legacy/v1/`](../_legacy/v1/) is historical reference only.

## Invariants

- Provider keys live in Cloudflare secrets and are read only after a request is authorized.
- Proxy-token plaintext is shown once and never stored.
- Every recognized credential slot is removed before exactly one provider key is set.
- Apart from CORS preflight, provider traffic needs an active, unexpired token scoped to that provider.
- Automated tests use fake keys and mock upstreams, never live providers.

## Request flow

`src/index.ts` sends WebSocket upgrades to `src/ws.ts`, `/admin` to the Hono app in `src/admin/`, and everything else to `src/proxy.ts`. The proxy path never imports Hono or admin code.

1. `identify()` picks the provider from the path and credential headers and takes the proxy token from them.
2. `authorize()` hashes the token, reads its record from KV, then checks status, expiry, provider scope, the loose per-location rate limit, and that the provider has a key.
3. `toUpstream()` swaps in the provider's origin, strips every credential slot and sets the one real key. Path and query stay as sent, minus `?key=`.
4. The upstream response streams back unchanged, and a best-effort `lastUsed` stamp is scheduled.

| Refusal                           | Status |
| --------------------------------- | ------ |
| Missing, unknown, disabled token  | 401    |
| Expired token (`token expired`)   | 401    |
| Token not scoped to the provider  | 403    |
| Rate limit (`Retry-After: 60`)    | 429    |
| Provider has no key on this proxy | 501    |
| Token store unreachable           | 503    |
| Upstream unreachable              | 502    |

The rate limiter fails open so abuse control can never take the proxy down. Expected refusals are not logged.

## Routing

Clients keep their provider's own paths and credential header, so they change only the base URL and key. Rules apply in order:

| Request                                         | Provider              | Key sent upstream as |
| ----------------------------------------------- | --------------------- | -------------------- |
| Path under `/api/`, Bearer or `x-api-key`       | OpenRouter            | Bearer               |
| `x-api-key`, or Bearer with `anthropic-version` | Anthropic             | `x-api-key`          |
| `x-goog-api-key`                                | Gemini                | `x-goog-api-key`     |
| Bearer on `/v1beta/openai/*`                    | Gemini (OpenAI-style) | Bearer               |
| Bearer                                          | OpenAI                | Bearer               |
| `?key=` and nothing above                       | Gemini                | `x-goog-api-key`     |

OpenRouter is matched by path because its Anthropic-style endpoint takes `x-api-key` too. Anthropic is matched by `anthropic-version` because its SDKs from 1.x send the key as Bearer. The upstream URL is built by changing the parsed URL's origin, never by resolving the path, so a `//host` path cannot escape to another host.

## Tokens and consistency

KV stores each token's metadata under `SHA-256(token)`: label, last four characters, provider scope, status, creation time and an optional UTC expiry. Expiry is checked on every read rather than with KV TTL, so expired rows stay visible.

`lastUsed` lives in a separate `<hash>:lu` key, so recording activity can never overwrite a revocation. It is stamped at most once per UTC day per token and isolate, to stay inside the free KV write quota.

KV has no atomic read-modify-write and no read-your-write guarantee. A `TokenWriter` Durable Object per token therefore serializes create, edit and delete, and merges from its own storage. KV stays the store the proxy reads. A tombstone stops a stale KV copy from reviving a deleted token; creating the same token again clears it.

KV changes can take a minute or more to reach other locations. To cut access everywhere at once, rotate the provider key.

## Protocols

**CORS.** `OPTIONS` is answered before auth because preflight carries no credentials. Real requests still go through auth. Gemini's upload-start response is returned unchanged, so the browser uploads straight to Google past the Worker's body limit.

**WebSockets.** An upgrade goes through the same auth, then the Worker fetches the upstream with an `Upgrade` header and bridges the two sockets. OpenAI's browser clients carry the token in an `openai-insecure-api-key.<token>` subprotocol, which is dropped before forwarding. Gemini Live takes its key in `?key=`. Auth and rate limiting happen once per connection; revocation affects the next connection, not an open one.

**OpenAI geo-block.** OpenAI requests go direct first. Only an `unsupported_country_region_territory` 403 is retried, once, through a Durable Object in the US jurisdiction. HTTP request bodies to OpenAI are buffered so they can be replayed.

## Admin dashboard

The dashboard lives under `/admin`. The browser sends the admin password but never receives `ADMIN_SECRET`. Sign-in compares in constant time, has its own per-IP rate limit, and sets a signed cookie the server expires after 24 hours. htmx loads from a CDN with a pinned SRI hash. The page's own script is served from `/admin/app.js`, so the CSP allows no inline or evaluated script.

The dashboard creates, lists, edits, disables and deletes tokens, and offers only providers that have a key. New plaintext appears once, with the base URL each client should use. Expiry is picked as a local date that ends at 23:59 and is stored in UTC; last used shows in days, then months.

## Tests

`bun run test` runs two vitest projects:

- `worker` runs the proxy inside workerd with `wrangler.toml`'s bindings, fake keys and a mocked `fetch`: routing, auth, credential stripping, CORS, rate limits, the geo-block fallback, streaming, WebSockets and the admin API.
- `sdk-compat` starts the real Worker locally in front of one mock upstream, then drives each supported client library (Node and Python) through it, checking the reply, the upstream path, the key slot and that the token never leaves.

A client is "tested" only once its real configuration runs through `test/sdk-compat/`. One that only shares a credential slot with a tested client is compatible by construction, not proven.
