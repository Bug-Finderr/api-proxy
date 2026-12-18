# Compatibility includes client behavior

## Problem

Several clients use the same wire-level credential slot, but still differ in base-URL joining, default endpoints, generated headers, transport, and streaming.

Slots also move between SDK majors. On 2026-10-21 Anthropic's SDKs (TypeScript 1.0, Python 2.0) switched `apiKey` from `x-api-key` to Bearer. Bearer meant OpenAI here, so a token scoped to both providers sent Anthropic traffic to OpenAI until routing learned that Bearer with `anthropic-version` means Anthropic. The suite caught it: the LangChain Anthropic case failed with 403 as soon as its SDK was current.

## Decision

Give each maintained library one end-to-end case in one language. Add a case when another library has distinct configuration or transport behavior, and remove one only when that client is no longer supported or its package is replaced. Do not duplicate every language binding of the same SDK family.

Route on signals every client of a provider sends: its credential slot, `anthropic-version` for Anthropic, and the `/api/` path for OpenRouter, whose Anthropic-style endpoint takes `x-api-key` too.

A client outside the suite may be described as compatible by routing construction when it supports a base-URL override and uses a proven credential slot. It is not tested compatible until its real configuration runs through the harness.

## Known caveats

- Legacy `google-generativeai` defaults to gRPC; use `transport="rest"` for this HTTP proxy.
- OpenAI-style clients may choose different default endpoints and usually expect `/v1` in the base URL (`/api/v1` for OpenRouter). Anthropic SDKs append `/v1/messages` themselves, so OpenRouter takes `/api`.
- `@google/genai` 3.x calls `/v1/...` by default, which passes through unchanged; its Live API needs `apiVersion: "v1beta"`.

Current cases and their setup are the files in `test/sdk-compat/`, which stays more accurate than a copied client list.
