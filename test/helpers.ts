import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { vi } from "vitest";

import worker from "../src";
import type { Env } from "../src/env";
import type { Provider } from "../src/providers";
import { mintToken, type TokenMetadata } from "../src/tokens";

export const TOKEN = "tk-test-token";
export const ALL: Provider[] = ["openai", "anthropic", "gemini", "openrouter"];

/** Run one request through the Worker, flushing waitUntil work before returning. */
export async function call(path: string, init?: RequestInit, bindings: Env = env): Promise<Response> {
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(`https://proxy.example${path}`, init), bindings, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

/** Store a token straight in KV, as the proxy reads it. */
export async function seed(token = TOKEN, providers = ALL, extra: Partial<TokenMetadata> = {}): Promise<string> {
  const { hash, meta } = await mintToken({ label: token, providers, token });
  await env.TOKENS.put(hash, JSON.stringify({ ...meta, ...extra }));
  return hash;
}

/** Replace fetch with a recorder that answers every upstream request with `reply`. */
export function mockUpstream(
  reply: (req: Request) => Response | Promise<Response> = () => Response.json({ ok: true }),
) {
  const sent: Request[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const req = new Request(input, init);
    sent.push(req);
    return reply(req);
  });
  return sent;
}

export const geo403 = () => Response.json({ error: { code: "unsupported_country_region_territory" } }, { status: 403 });

/** A US_EGRESS stand-in that records the jurisdiction, object name and request of each egress hop. */
export function fakeEgress(reply: () => Response = () => Response.json({ via: "egress" })) {
  const hops: { jurisdiction: string; name: string; req: Request }[] = [];
  const namespace = {
    jurisdiction: (jurisdiction: string) => ({
      getByName: (name: string) => ({
        fetch: async (req: Request) => {
          hops.push({ jurisdiction, name, req });
          return reply();
        },
      }),
    }),
  };
  return { hops, env: { ...env, US_EGRESS: namespace as unknown as DurableObjectNamespace } };
}

export const limiter = (limit: RateLimit["limit"]): Env => ({ ...env, RATE_LIMITER: { limit } });

/** Every place a credential can ride upstream, for leak checks. */
export const credentialSlots = (req: Request) => [req.url, ...[...req.headers].flat()].join("|");
