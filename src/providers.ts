import { DurableObject } from "cloudflare:workers";

import type { Env } from "./env";

export const PROVIDERS = {
  openai: { origin: "https://api.openai.com", key: "OPENAI_API_KEY", upstream: "OPENAI_UPSTREAM" },
  anthropic: { origin: "https://api.anthropic.com", key: "ANTHROPIC_API_KEY", upstream: "ANTHROPIC_UPSTREAM" },
  gemini: { origin: "https://generativelanguage.googleapis.com", key: "GEMINI_API_KEY", upstream: "GEMINI_UPSTREAM" },
  openrouter: { origin: "https://openrouter.ai", key: "OPENROUTER_API_KEY", upstream: "OPENROUTER_UPSTREAM" },
} as const;

export type Provider = keyof typeof PROVIDERS;

export const isProvider = (p: string): p is Provider => Object.hasOwn(PROVIDERS, p);
export const PROVIDER_IDS = Object.keys(PROVIDERS).filter(isProvider);

/** Where a request goes, the proxy token it carries, and the header that takes the real key upstream. */
export interface Route {
  provider: Provider;
  token: string;
  slot: "authorization" | "x-api-key" | "x-goog-api-key";
}

/**
 * Infer the provider from the path and credential headers the client already uses. `bearerElsewhere` is a
 * Bearer-equivalent token carried outside the headers (OpenAI's browser WebSocket subprotocol).
 */
export function identify(req: Request, url: URL, bearerElsewhere?: string): Route | null {
  const h = req.headers;
  const bearer = /^Bearer\s+(.+)$/i.exec(h.get("authorization") ?? "")?.[1]?.trim() || bearerElsewhere;
  const apiKey = h.get("x-api-key");
  const route = (provider: Provider, token: string | null | undefined, slot: Route["slot"]) =>
    token ? { provider, token, slot } : null;

  // Path first: OpenRouter's Anthropic-style endpoint takes x-api-key too.
  if (url.pathname.startsWith("/api/")) return route("openrouter", bearer || apiKey, "authorization");
  // Anthropic SDKs from 1.x send the key as Bearer, but always with anthropic-version.
  if (apiKey || h.has("anthropic-version")) return route("anthropic", apiKey || bearer, "x-api-key");
  const googKey = h.get("x-goog-api-key");
  if (googKey) return route("gemini", googKey, "x-goog-api-key");
  if (bearer) return route(url.pathname.startsWith("/v1beta/openai/") ? "gemini" : "openai", bearer, "authorization");
  return route("gemini", url.searchParams.get("key"), "x-goog-api-key");
}

/** Point the request at its provider, strip every credential slot, then set the one real key. */
export function toUpstream(url: URL, headers: Headers, route: Route, key: string, env: Env): void {
  // Mutate the parsed URL: resolving the path against the origin would let `//host` paths escape it.
  const origin = new URL(env[PROVIDERS[route.provider].upstream] || PROVIDERS[route.provider].origin);
  url.protocol = origin.protocol;
  url.hostname = origin.hostname;
  url.port = origin.port;
  url.searchParams.delete("key");
  for (const slot of ["authorization", "x-api-key", "x-goog-api-key"]) headers.delete(slot);
  headers.set(route.slot, route.slot === "authorization" ? `Bearer ${key}` : key);
}

const EGRESS_POOL = 8;

/** Fetch upstream, retrying an OpenAI geo-403 once from a US-jurisdiction Durable Object. */
export async function fetchUpstream(env: Env, provider: Provider, request: () => Request): Promise<Response> {
  const res = await fetch(request());
  if (provider !== "openai" || res.status !== 403) return res;
  if (!(await res.clone().text()).includes("unsupported_country_region_territory")) return res;
  console.warn("openai geo-403; retrying via the US egress DO");
  const name = `oa-egress-${Math.floor(Math.random() * EGRESS_POOL)}`;
  return env.US_EGRESS.jurisdiction("us").getByName(name).fetch(request());
}

// Edge retries keep the blocked colo's egress; a US-jurisdiction DO egresses elsewhere.
export class UsEgress extends DurableObject<Env> {
  override fetch(request: Request): Promise<Response> {
    return fetch(request);
  }
}
