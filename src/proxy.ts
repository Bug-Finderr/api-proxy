// Hot path: must not import Hono or admin code.
import { authorize, reject } from "./auth";
import type { Env } from "./env";
import { fetchUpstream, identify, toUpstream } from "./providers";
import { touchLastUsed } from "./tokens";

// Browser uploads to Gemini break unless these response headers are exposed.
const EXPOSE_HEADERS = "x-goog-upload-url, x-goog-upload-status, x-goog-upload-chunk-granularity";

export async function handleProxy(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const res = req.method === "OPTIONS" ? preflight(req) : await forward(req, env, ctx);
  // Reflective CORS serves browser SDKs; provider keys never leave the Worker.
  const origin = req.headers.get("origin");
  if (origin) {
    res.headers.set("access-control-allow-origin", origin);
    res.headers.append("vary", "Origin");
    res.headers.set("access-control-expose-headers", EXPOSE_HEADERS);
  }
  return res;
}

// Preflight carries no credentials, so it is answered before any auth or upstream work.
const preflight = (req: Request) =>
  new Response(null, {
    status: 204,
    headers: {
      "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
      "access-control-allow-headers": req.headers.get("access-control-request-headers") || "*",
      "access-control-max-age": "86400",
    },
  });

async function forward(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(req.url);
  const route = identify(req, url);
  if (!route) return reject(401, "missing token");
  const auth = await authorize(env, route);
  if (auth instanceof Response) return auth;

  const headers = new Headers(req.headers);
  toUpstream(url, headers, route, auth.key, env);
  // OpenAI bodies are buffered so a geo-403 can be replayed through the egress DO.
  const body = route.provider === "openai" && req.body ? await req.arrayBuffer() : req.body;
  let res: Response;
  try {
    res = await fetchUpstream(env, route.provider, () => new Request(url, { method: req.method, headers, body }));
  } catch (err) {
    console.error("upstream fetch failed", err);
    return reject(502, "upstream request failed");
  }
  ctx.waitUntil(touchLastUsed(env.TOKENS, auth.hash));
  return new Response(res.body, res);
}
