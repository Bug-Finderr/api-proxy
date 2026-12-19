import { env } from "cloudflare:workers";
import { serializeSigned } from "hono/utils/cookie";
import { describe, expect, it } from "vitest";

import { readToken, sha256hex } from "../src/tokens";
import { FAKE } from "./fakes";
import { call } from "./helpers";

const now = () => Math.floor(Date.now() / 1000);
const session = (issued = now()) => serializeSigned("ap_admin", String(issued), FAKE.ADMIN_SECRET);

const form = (data: Record<string, string | string[]>, method = "POST") => ({
  method,
  body: new URLSearchParams(Object.entries(data).flatMap(([k, v]) => [v].flat().map((x) => [k, x]))),
});

async function admin(path: string, init: RequestInit = {}) {
  return call(`/admin${path}`, { ...init, headers: { cookie: await session() } });
}

const create = (data: Record<string, string | string[]>) =>
  admin("/api/tokens", form({ label: "test", providers: "openai", ...data }));
const update = async (token: string, data: Record<string, string>) =>
  admin(`/api/tokens/${await sha256hex(token)}`, form(data, "PUT"));
const validate = async (token: string) => readToken(env.TOKENS, await sha256hex(token));

describe("sign-in", () => {
  it("issues a session cookie for the right password only", async () => {
    expect((await call("/admin/login", form({ password: "wrong" }))).status).toBe(401);
    const ok = await call("/admin/login", form({ password: FAKE.ADMIN_SECRET }));
    expect(ok.status).toBe(200);
    const cookie = ok.headers.get("set-cookie")?.split(";")[0] ?? "";
    expect((await call("/admin/api/tokens", { headers: { cookie } })).status).toBe(200);
  });

  it("throttles logins per client IP", async () => {
    const keys: string[] = [];
    const limited = {
      ...env,
      LOGIN_LIMITER: {
        limit: async ({ key }: { key: string }) => {
          keys.push(key);
          return { success: false };
        },
      },
    };
    const res = await call(
      "/admin/login",
      { ...form({ password: FAKE.ADMIN_SECRET }), headers: { "cf-connecting-ip": "203.0.113.9" } },
      limited,
    );
    expect(res.status).toBe(429);
    expect(keys).toEqual(["login:203.0.113.9"]);
  });

  it.each([
    { name: "no cookie", cookie: "" },
    { name: "a garbage cookie", cookie: "ap_admin=123.deadbeef" },
    { name: "a cookie older than 24h", cookie: () => session(now() - 86_401) },
    { name: "a signature for another value", cookie: async () => (await session()).replace(/=\d+/, `=${now() + 1}`) },
  ])("refuses API calls with $name", async ({ cookie }) => {
    const value = typeof cookie === "function" ? await cookie() : cookie;
    expect((await call("/admin/api/tokens", { headers: { cookie: value } })).status).toBe(401);
  });

  it("serves the sign-in page to the signed-out dashboard, with strict headers", async () => {
    const res = await call("/admin");
    expect(await res.text()).toContain('id="login-error"');
    const csp = res.headers.get("content-security-policy");
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'self' https://unpkg.com/htmx.org@2.0.11/dist/htmx.min.js");
    expect(csp).not.toContain("unsafe-eval");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
  });

  it("serves the dashboard script without a session", async () => {
    const res = await call("/admin/app.js");
    expect(res.headers.get("content-type")).toContain("text/javascript");
    expect(await res.text()).toContain("htmx:configRequest");
  });
});

describe("dashboard", () => {
  it("offers only providers that have a key", async () => {
    const page = await call("/admin", { headers: { cookie: await session() } }, { ...env, GEMINI_API_KEY: undefined });
    const offered = [...(await page.text()).matchAll(/name="providers" value="(\w+)"/g)].map((m) => m[1]);
    expect(offered).toEqual(["openai", "anthropic", "openrouter"]);
  });

  it("lists every token, past one bulk read", async () => {
    await Promise.all(Array.from({ length: 51 }, (_, i) => create({ label: `bulk-${i}`, token: `bulk-token-${i}` })));
    const table = await (await admin("/api/tokens")).text();
    expect(table.match(/<tr\s+id="tok-/g)).toHaveLength(51);
  });
});

describe("creating tokens", () => {
  it("creates a custom token the proxy accepts, never storing its plaintext", async () => {
    expect((await create({ token: "custom-token-1", providers: ["openai", "openrouter"] })).status).toBe(200);
    expect(await validate("custom-token-1")).toMatchObject({ providers: ["openai", "openrouter"], last4: "en-1" });
    expect(await env.TOKENS.get(await sha256hex("custom-token-1"))).not.toContain("custom-token-1");
  });

  it("shows a generated token once, with base URLs per client and the new row", async () => {
    const body = await (await create({ providers: ["openrouter"] })).text();
    expect(body).toMatch(/<code class="mono">ptk_[\w-]{32}<\/code\s*>/);
    expect(body).toContain("https://proxy.example/api/v1");
    expect(body).toContain('hx-swap-oob="afterbegin:#rows"');
  });

  it.each<{ name: string; data: Record<string, string>; status: number }>([
    { name: "a blank label", data: { label: " " }, status: 400 },
    { name: "no provider", data: { providers: "nope" }, status: 400 },
    { name: "a short custom token", data: { token: "tiny" }, status: 400 },
    { name: "an unparseable expiry", data: { expiresAt: "not-a-date" }, status: 400 },
    { name: "an expiry without an offset", data: { expiresAt: "2030-01-01T00:00" }, status: 400 },
    { name: "an expiry preset the page never resolved", data: { expiresIn: "7" }, status: 400 },
  ])("400s $name", async ({ data, status }) => {
    expect((await create({ token: "refused-token", ...data })).status).toBe(status);
    expect(await validate("refused-token")).toBeNull();
  });

  it("409s a duplicate custom token instead of overwriting it", async () => {
    await create({ label: "first", token: "duplicate-token" });
    expect((await create({ label: "second", token: "duplicate-token" })).status).toBe(409);
    expect(await validate("duplicate-token")).toMatchObject({ label: "first" });
  });
});

describe("editing tokens", () => {
  it("disables, re-enables and deletes", async () => {
    await create({ token: "edit-token-1" });
    await update("edit-token-1", { status: "disabled" });
    expect(await validate("edit-token-1")).toBeNull();
    await update("edit-token-1", { status: "active" });
    expect(await validate("edit-token-1")).toMatchObject({ status: "active" });
    expect((await admin(`/api/tokens/${await sha256hex("edit-token-1")}`, { method: "DELETE" })).status).toBe(200);
    expect(await validate("edit-token-1")).toBeNull();
  });

  it("sets an expiry the proxy honours, keeps lastUsed on the row, and clears it", async () => {
    await create({ token: "edit-token-2" });
    await env.TOKENS.put(`${await sha256hex("edit-token-2")}:lu`, "2026-07-01T00:00:00.000Z");
    const row = await (await update("edit-token-2", { expiresAt: "2020-01-01T00:00:00.000Z" })).text();
    expect(row).toContain('class="state expired"');
    expect(row).toContain('datetime="2026-07-01T00:00:00.000Z"');
    expect(await validate("edit-token-2")).toBe("expired");
    await update("edit-token-2", { expiresAt: "" });
    expect(await env.TOKENS.get(await sha256hex("edit-token-2"))).not.toContain("expiresAt");
  });

  it.each<{ name: string; data: Record<string, string> }>([
    { name: "a bad status", data: { status: "banana" } },
    { name: "an expiry without an offset", data: { expiresAt: "2030-01-01T00:00" } },
    { name: "nothing to change", data: {} },
  ])("400s $name and leaves the token alone", async ({ data }) => {
    await create({ token: "edit-token-3" });
    await update("edit-token-3", { status: "disabled" });
    expect((await update("edit-token-3", data)).status).toBe(400);
    expect(await validate("edit-token-3")).toBeNull();
  });

  it("400s a malformed token id", async () => {
    expect((await admin("/api/tokens/xyz", form({ status: "disabled" }, "PUT"))).status).toBe(400);
    expect((await admin("/api/tokens/xyz", { method: "DELETE" })).status).toBe(400);
  });
});

// KV has no read-your-write or atomic update; TokenWriter must keep edits consistent anyway.
describe("TokenWriter consistency", () => {
  it("keeps a token disabled when an expiry edit races the disable", async () => {
    expect((await create({ token: "race-check-token" })).status).toBe(200);
    for (let i = 0; i < 5; i++) {
      await update("race-check-token", { status: "active" });
      await Promise.all([
        update("race-check-token", { status: "disabled" }),
        update("race-check-token", { expiresAt: "2040-01-01T00:00:00.000Z" }),
      ]);
      expect(await validate("race-check-token")).toBeNull();
    }
  });

  it("merges from its own storage, not a stale KV echo", async () => {
    expect((await create({ token: "stale-echo-token" })).status).toBe(200);
    await update("stale-echo-token", { status: "disabled" });
    const hash = await sha256hex("stale-echo-token");
    const record = await env.TOKENS.get<object>(hash, "json");
    await env.TOKENS.put(hash, JSON.stringify({ ...record, status: "active" }));
    await update("stale-echo-token", { expiresAt: "2040-01-01T00:00:00.000Z" });
    expect(await validate("stale-echo-token")).toBeNull();
  });

  it("never revives a deleted token from a stale echo, but a recreated one edits normally", async () => {
    expect((await create({ token: "tombstone-token" })).status).toBe(200);
    const hash = await sha256hex("tombstone-token");
    const record = await env.TOKENS.get(hash);
    await admin(`/api/tokens/${hash}`, { method: "DELETE" });
    await env.TOKENS.put(hash, record ?? "");
    expect((await update("tombstone-token", { status: "active" })).status).toBe(404);

    await env.TOKENS.delete(hash);
    expect((await create({ token: "tombstone-token" })).status).toBe(200);
    expect((await update("tombstone-token", { status: "disabled" })).status).toBe(200);
    expect(await validate("tombstone-token")).toBeNull();
  });
});
