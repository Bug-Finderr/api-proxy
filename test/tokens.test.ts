import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { kvWrite, luKey, touchLastUsed } from "../src/tokens";

// The stamp is the only per-request KV write, so it stays inside the free daily write quota.
describe("touchLastUsed", () => {
  beforeAll(() => vi.setSystemTime(new Date("2026-07-08T12:00:00Z")));
  afterAll(() => vi.useRealTimers());

  it("writes at most once per UTC day per token", async () => {
    await touchLastUsed(env.TOKENS, "daily");
    expect(await env.TOKENS.get(luKey("daily"))).toBe("2026-07-08T12:00:00.000Z");
    await env.TOKENS.delete(luKey("daily"));
    await touchLastUsed(env.TOKENS, "daily");
    expect(await env.TOKENS.get(luKey("daily"))).toBeNull();
  });

  it("retries the same day after a failed write", async () => {
    const failing = { put: () => Promise.reject(new Error("KV PUT failed: 429")) } as unknown as KVNamespace;
    await touchLastUsed(failing, "retry");
    await touchLastUsed(env.TOKENS, "retry");
    expect(await env.TOKENS.get(luKey("retry"))).toBeTruthy();
  });
});

// Two quick edits to one token make KV refuse the second write for a second.
describe("kvWrite", () => {
  it("retries a write KV refused for coming too soon", async () => {
    const write = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("KV PUT failed: 429 Too Many Requests"))
      .mockResolvedValue(undefined);
    await kvWrite(write);
    expect(write).toHaveBeenCalledTimes(2);
  });

  it("passes any other failure straight through", async () => {
    const write = vi.fn<() => Promise<void>>().mockRejectedValue(new Error("KV PUT failed: 500"));
    await expect(kvWrite(write)).rejects.toThrow("500");
    expect(write).toHaveBeenCalledTimes(1);
  });
});
