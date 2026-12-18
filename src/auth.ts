import type { Env } from "./env";
import { PROVIDERS, type Route } from "./providers";
import { readToken, sha256hex } from "./tokens";

export const reject = (status: number, error: string, headers?: HeadersInit) =>
  Response.json({ error }, { status, headers });

/** The token's hash and the provider key to send upstream, or the response refusing the request. */
export async function authorize(env: Env, route: Route): Promise<{ hash: string; key: string } | Response> {
  const hash = await sha256hex(route.token);
  let meta: Awaited<ReturnType<typeof readToken>>;
  try {
    meta = await readToken(env.TOKENS, hash);
  } catch (err) {
    // A KV outage or spent read quota gets a clear 503, not an unhandled exception.
    console.error("token store read failed", err);
    return reject(503, "token store unavailable");
  }
  if (meta === "expired") return reject(401, "token expired");
  if (!meta) return reject(401, "invalid or revoked token");
  if (!meta.providers.includes(route.provider)) return reject(403, "token not allowed for provider");
  // Fail open: the limiter is loose per-location abuse control and must never take the proxy down.
  try {
    if (!(await env.RATE_LIMITER.limit({ key: hash })).success)
      return reject(429, "rate limit exceeded", { "retry-after": "60" });
  } catch {}
  const key = env[PROVIDERS[route.provider].key];
  return key ? { hash, key } : reject(501, `${route.provider} is not configured on this proxy`);
}
