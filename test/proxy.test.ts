import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Env } from "../src/env";
import type { Provider } from "../src/providers";
import { sha256hex, type TokenMetadata } from "../src/tokens";
import { FAKE } from "./fakes";
import { call, credentialSlots, fakeEgress, geo403, limiter, mockUpstream, seed, TOKEN } from "./helpers";

const SLOTS = ["authorization", "x-api-key", "x-goog-api-key"];
const bearer = { authorization: `Bearer ${TOKEN}` };
const post = (headers: HeadersInit = bearer, body = '{"model":"m"}') => ({ method: "POST", headers, body });

beforeEach(() => seed());

describe("routing", () => {
  it.each<{ name: string; path: string; headers: Record<string, string>; upstream: string; key: [string, string] }>([
    {
      name: "OpenAI by Bearer",
      path: "/v1/chat/completions",
      headers: bearer,
      upstream: "https://api.openai.com/v1/chat/completions",
      key: ["authorization", `Bearer ${FAKE.OPENAI_API_KEY}`],
    },
    {
      name: "Anthropic by x-api-key",
      path: "/v1/messages",
      headers: { "x-api-key": TOKEN },
      upstream: "https://api.anthropic.com/v1/messages",
      key: ["x-api-key", FAKE.ANTHROPIC_API_KEY],
    },
    {
      name: "Anthropic by Bearer with anthropic-version (SDK 1.x)",
      path: "/v1/messages",
      headers: { ...bearer, "anthropic-version": "2026-10-21" },
      upstream: "https://api.anthropic.com/v1/messages",
      key: ["x-api-key", FAKE.ANTHROPIC_API_KEY],
    },
    {
      name: "Gemini by x-goog-api-key",
      path: "/v1beta/models/m:generateContent",
      headers: { "x-goog-api-key": TOKEN },
      upstream: "https://generativelanguage.googleapis.com/v1beta/models/m:generateContent",
      key: ["x-goog-api-key", FAKE.GEMINI_API_KEY],
    },
    {
      name: "Gemini by ?key=, which leaves the URL",
      path: `/v1beta/models/m:streamGenerateContent?key=${TOKEN}&alt=sse`,
      headers: {},
      upstream: "https://generativelanguage.googleapis.com/v1beta/models/m:streamGenerateContent?alt=sse",
      key: ["x-goog-api-key", FAKE.GEMINI_API_KEY],
    },
    {
      name: "Gemini's OpenAI-compatible API by Bearer",
      path: "/v1beta/openai/chat/completions",
      headers: bearer,
      upstream: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
      key: ["authorization", `Bearer ${FAKE.GEMINI_API_KEY}`],
    },
    {
      name: "OpenRouter by Bearer",
      path: "/api/v1/chat/completions",
      headers: bearer,
      upstream: "https://openrouter.ai/api/v1/chat/completions",
      key: ["authorization", `Bearer ${FAKE.OPENROUTER_API_KEY}`],
    },
    {
      name: "OpenRouter by x-api-key (Anthropic SDK)",
      path: "/api/v1/messages",
      headers: { "x-api-key": TOKEN, "anthropic-version": "2023-06-01" },
      upstream: "https://openrouter.ai/api/v1/messages",
      key: ["authorization", `Bearer ${FAKE.OPENROUTER_API_KEY}`],
    },
  ])("$name", async ({ path, headers, upstream, key: [slot, value] }) => {
    const sent = mockUpstream();
    const res = await call(path, post(headers));
    expect(res.status).toBe(200);
    expect(sent).toHaveLength(1);
    const [req] = sent;
    expect(req.url).toBe(upstream);
    expect(await req.text()).toBe('{"model":"m"}');
    // Strip all, then set one: only the provider's slot carries a key, and never the token.
    for (const s of SLOTS) expect(req.headers.get(s)).toBe(s === slot ? value : null);
    expect(credentialSlots(req)).not.toContain(TOKEN);
  });

  it("forwards a bodiless GET and stamps lastUsed", async () => {
    const sent = mockUpstream();
    expect((await call("/v1/models", { headers: bearer })).status).toBe(200);
    expect(sent[0].method).toBe("GET");
    expect(await env.TOKENS.get(`${await sha256hex(TOKEN)}:lu`)).toBeTruthy();
  });

  it("gives x-api-key precedence and strips every other slot", async () => {
    const sent = mockUpstream();
    await call(
      "/v1/messages?key=DECOY-QUERY",
      post({ "x-api-key": TOKEN, authorization: "Bearer DECOY-BEARER", "x-goog-api-key": "DECOY-GOOG" }),
    );
    expect(new URL(sent[0].url).hostname).toBe("api.anthropic.com");
    expect(credentialSlots(sent[0])).not.toMatch(/DECOY|tk-test-token/);
  });

  it("keeps a `//host` path on the provider's origin", async () => {
    const sent = mockUpstream();
    await call("//evil.example/v1/chat/completions", post());
    expect(new URL(sent[0].url).origin).toBe("https://api.openai.com");
  });
});

describe("refusals never reach upstream", () => {
  it.each<{
    name: string;
    status: number;
    error: string;
    headers?: Record<string, string>;
    meta?: Partial<TokenMetadata>;
    providers?: Provider[];
    env?: Env;
  }>([
    { name: "no token", status: 401, error: "missing token", headers: {} },
    { name: "unknown token", status: 401, error: "invalid or revoked token", headers: { "x-api-key": "tk-unknown" } },
    { name: "disabled token", status: 401, error: "invalid or revoked token", meta: { status: "disabled" } },
    { name: "expired token", status: 401, error: "token expired", meta: { expiresAt: "2020-01-01T00:00:00.000Z" } },
    { name: "malformed expiry", status: 401, error: "invalid or revoked token", meta: { expiresAt: "not-a-date" } },
    { name: "provider out of scope", status: 403, error: "token not allowed for provider", providers: ["gemini"] },
    {
      name: "token store outage",
      status: 503,
      error: "token store unavailable",
      env: { ...env, TOKENS: { get: () => Promise.reject(new Error("kv down")) } as unknown as KVNamespace },
    },
    {
      name: "unconfigured provider",
      status: 501,
      error: "openai is not configured on this proxy",
      env: { ...env, OPENAI_API_KEY: undefined },
    },
  ])("$status for $name", async ({ status, error, headers, meta, providers, env: bindings }) => {
    await seed(TOKEN, providers, meta);
    const sent = mockUpstream();
    const res = await call("/v1/chat/completions", post(headers), bindings);
    expect(res.status).toBe(status);
    expect(await res.json()).toEqual({ error });
    expect(sent).toHaveLength(0);
  });

  it("429s with Retry-After when the limiter denies", async () => {
    const sent = mockUpstream();
    const res = await call(
      "/v1/chat/completions",
      post(),
      limiter(async () => ({ success: false })),
    );
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("60");
    expect(sent).toHaveLength(0);
  });
});

describe("rate limiter", () => {
  it("is keyed on the token hash", async () => {
    mockUpstream();
    const keys: string[] = [];
    await call(
      "/v1/chat/completions",
      post(),
      limiter(async ({ key }) => {
        keys.push(key);
        return { success: true };
      }),
    );
    expect(keys).toEqual([await sha256hex(TOKEN)]);
  });

  it("fails open when it errors", async () => {
    mockUpstream();
    const res = await call(
      "/v1/chat/completions",
      post(),
      limiter(() => Promise.reject(new Error("down"))),
    );
    expect(res.status).toBe(200);
  });
});

describe("upstream", () => {
  it("502s when the fetch throws", async () => {
    mockUpstream(() => Promise.reject(new Error("connection reset")));
    expect((await call("/v1/chat/completions", post())).status).toBe(502);
  });

  it("retries an OpenAI geo-403 once through the US egress DO, with the real key and body", async () => {
    mockUpstream(geo403);
    vi.spyOn(Math, "random").mockReturnValue(0.99);
    const egress = fakeEgress();
    const res = await call("/v1/chat/completions", post(bearer, '{"messages":"hi"}'), egress.env);
    expect(await res.json()).toEqual({ via: "egress" });
    const [{ jurisdiction, name, req }] = egress.hops;
    expect([jurisdiction, name]).toEqual(["us", "oa-egress-7"]);
    expect(req.url).toBe("https://api.openai.com/v1/chat/completions");
    expect(req.headers.get("authorization")).toBe(`Bearer ${FAKE.OPENAI_API_KEY}`);
    expect(await req.text()).toBe('{"messages":"hi"}');
  });

  it.each([
    { name: "another OpenAI 403", path: "/v1/chat/completions", reply: () => Response.json({}, { status: 403 }) },
    { name: "a geo-403 from another provider", path: "/api/v1/chat/completions", reply: geo403 },
  ])("passes $name straight through", async ({ path, reply }) => {
    mockUpstream(reply);
    const egress = fakeEgress();
    expect((await call(path, post(), egress.env)).status).toBe(403);
    expect(egress.hops).toHaveLength(0);
  });

  it("streams SSE chunk by chunk", async () => {
    const { promise: gate, resolve: release } = Promise.withResolvers<void>();
    mockUpstream(() => {
      const enc = new TextEncoder();
      const body = new ReadableStream({
        async start(c) {
          c.enqueue(enc.encode("data: a\n\n"));
          await gate;
          c.enqueue(enc.encode("data: [DONE]\n\n"));
          c.close();
        },
      });
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    });
    const res = await call("/v1/chat/completions", post());
    const reader = res.body?.getReader();
    if (!reader) throw new Error("no body");
    const text = async () => new TextDecoder().decode((await reader.read()).value);
    // The first event arrives while the upstream still holds the second.
    expect(await text()).toBe("data: a\n\n");
    release();
    expect(await text()).toBe("data: [DONE]\n\n");
  });
});

describe("CORS", () => {
  const origin = "https://app.example";

  it("answers preflight without auth or upstream", async () => {
    const sent = mockUpstream();
    const res = await call("/v1/messages", {
      method: "OPTIONS",
      headers: { origin, "access-control-request-headers": "x-api-key, content-type" },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe(origin);
    expect(res.headers.get("access-control-allow-headers")).toBe("x-api-key, content-type");
    expect(sent).toHaveLength(0);
  });

  it("reflects Origin and exposes the Gemini upload headers, only when Origin is sent", async () => {
    mockUpstream();
    const cors = await call("/v1/chat/completions", post({ ...bearer, origin }));
    expect(cors.headers.get("access-control-allow-origin")).toBe(origin);
    expect(cors.headers.get("access-control-expose-headers")).toContain("x-goog-upload-url");
    const plain = await call("/v1/chat/completions", post());
    expect(plain.headers.get("access-control-allow-origin")).toBeNull();
  });
});
