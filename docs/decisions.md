# Decisions

Why the design in [architecture.md](architecture.md) is the way it is. Keep dates, sample sizes and known gaps.

## Route on the client's own slot and path

Clients already pick a credential header for their provider, so routing on it keeps native paths and avoids a proxy-specific prefix. Slots move between SDK majors, though: on 2026-10-21 Anthropic's SDKs (TS 1.0, Python 2.0) switched `apiKey` from `x-api-key` to Bearer. Bearer alone meant OpenAI here, so a token scoped to both would have sent Anthropic traffic to OpenAI. Every Anthropic client sends `anthropic-version`, so Bearer with that header now means Anthropic. OpenRouter is routed by its `/api/` path first, because its Anthropic-style endpoint takes `x-api-key` too.

Each maintained client library gets one case in `test/clients/`, added when a library has its own base-URL, endpoint or transport behaviour. Known client quirks:

- OpenAI-style clients want `/v1` (or `/api/v1` for OpenRouter) in the base URL; Anthropic SDKs append `/v1/messages` themselves.
- `@google/genai` 3.x calls `/v1/...` by default; the Live API needs `apiVersion: "v1beta"`.
- Legacy `google-generativeai` defaults to gRPC; use `transport="rest"`.

## Check token expiry on read

KV expiry has a 60-second floor, deletes the record and would orphan its `:lu` key. Checking the stored `expiresAt` on each read costs nothing extra and uses the latest edit. Malformed values are refused, so a bad date can never fail open. An expired token gets a distinct `token expired` message.

## Rate limiting is loose abuse control

The Workers rate-limit binding needs no storage and keys on the token hash, not the plaintext. Its counters are per location and eventually consistent: configured for 2 per 60 seconds, a local burst let about 13 through before denials began. It fails open; revocation and scope are the real access controls. `Retry-After` is a fixed 60 seconds because the binding gives no reset time. Free-plan eligibility is undocumented, but it deploys and enforces on a Free account. [Binding docs](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/).

## The free KV write quota is the budget

Stamping `lastUsed` on every request spent half the daily 1,000 free KV writes after about 500 requests, while reads allow 100,000. The stamp is now the first use per UTC day per token per isolate, in its own `<hash>:lu` key, scheduled with `waitUntil` so a failed write only leaves stale dashboard data. Isolate churn can still write more than once a day. [KV pricing](https://developers.cloudflare.com/kv/platform/pricing/).

## Admin edits go through a Durable Object

KV cannot do an atomic read-modify-write and does not promise read-your-write. A stale KV copy once revived a disabled token. One `TokenWriter` per token serializes edits and merges from its own storage, and a tombstone marks deleted tokens.

## CORS preflight skips auth, uploads skip the Worker

Preflight never carries the real request's credentials, so it gets a 204 before auth. Gemini's `x-goog-upload-url` is already self-authenticating; returning it unchanged lets large uploads go straight to Google instead of through the Worker's body limit.

## WebSockets need their own credential handling

Browser WebSockets cannot set headers: OpenAI's browser clients put the key in an `openai-insecure-api-key.<key>` subprotocol, Gemini Live uses `?key=`. Sockets opened with the constructor cannot use half-open close, which close-code forwarding needs, so the Worker fetches the upgrade and bridges both sides by hand. OpenAI Realtime and Responses upgrades were verified live on 2026-07-05; Gemini Live is mock-only.

## Retry OpenAI geo-blocks from a US Durable Object

Probes sometimes got OpenAI's `unsupported_country_region_territory` through the Worker (observed from HKG, not from SIN) while Anthropic worked. Retrying inside the same invocation kept the same egress. After the fix, 25 of 25 requests through US-jurisdiction Durable Objects returned 200, from DFW, LAX, DEN, SJC and SEA. Only that 403 is retried, so normal requests pay no extra hop.

Rejected: Smart Placement and location hints (no egress guarantee), dedicated egress IPs (not on Free), a third-party relay (it would hold the key), and routing everything through the Durable Object (an extra hop and charge on every request). OpenRouter documents no country block, so its 403s pass straight through.
