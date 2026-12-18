import { authorize, reject } from "./auth";
import type { Env } from "./env";
import { fetchUpstream, identify, type Route, toUpstream } from "./providers";
import { touchLastUsed } from "./tokens";

// Browsers cannot set WebSocket headers, so OpenAI's browser clients send the key as a subprotocol.
const KEY_PROTOCOL = "openai-insecure-api-key.";
// A peer may not send these codes with close(); they are forwarded as a bare close().
const UNSENDABLE = new Set([1004, 1005, 1006, 1015]);

export const forwardCloseCode = (code: number): number | null =>
  code >= 1000 && code <= 4999 && !UNSENDABLE.has(code) ? code : null;

export async function handleWsProxy(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(req.url);
  const offered = (req.headers.get("sec-websocket-protocol") ?? "").split(",").map((p) => p.trim());
  const smuggled = offered.find((p) => p.startsWith(KEY_PROTOCOL))?.slice(KEY_PROTOCOL.length);
  const route: Route | null =
    identify(req, url) ?? (smuggled ? { provider: "openai", token: smuggled, slot: "authorization" } : null);
  if (!route) return reject(401, "missing token");
  const auth = await authorize(env, route);
  if (auth instanceof Response) return auth;

  const headers = new Headers(req.headers);
  toUpstream(url, headers, route, auth.key, env);
  if (route.provider === "gemini" && route.slot === "x-goog-api-key") {
    // Gemini Live takes its key in the query.
    headers.delete("x-goog-api-key");
    url.searchParams.set("key", auth.key);
  }
  // The runtime owns the handshake; forward only the subprotocols that carry no key.
  for (const h of ["sec-websocket-key", "sec-websocket-version", "sec-websocket-accept", "sec-websocket-protocol"])
    headers.delete(h);
  const kept = offered.filter((p) => p && !p.startsWith(KEY_PROTOCOL));
  if (kept.length) headers.set("sec-websocket-protocol", kept.join(", "));
  headers.set("upgrade", "websocket");

  let res: Response;
  try {
    // Workers open upstream sockets by fetching the https URL with an Upgrade header.
    res = await fetchUpstream(env, route.provider, () => new Request(url, { headers }));
  } catch (err) {
    console.error("ws upstream connect failed", err);
    return reject(502, "upstream connect failed");
  }
  const upstream = res.webSocket;
  if (!upstream) return res;

  const [client, server] = Object.values(new WebSocketPair());
  for (const socket of [upstream, server]) {
    // This compatibility date delivers Blob frames by default, which send() silently drops.
    socket.binaryType = "arraybuffer";
    socket.accept({ allowHalfOpen: true });
  }
  bridge(server, upstream);
  bridge(upstream, server);
  ctx.waitUntil(touchLastUsed(env.TOKENS, auth.hash));

  // Browsers fail the handshake unless the server echoes one of the offered subprotocols.
  const negotiated = res.headers.get("sec-websocket-protocol");
  return new Response(null, {
    status: 101,
    webSocket: client,
    headers: negotiated ? { "sec-websocket-protocol": negotiated } : undefined,
  });
}

function bridge(from: WebSocket, to: WebSocket): void {
  from.addEventListener("message", (e) => {
    try {
      to.send(e.data);
    } catch {}
  });
  from.addEventListener("close", (e) => {
    try {
      const code = forwardCloseCode(e.code);
      if (code) to.close(code, e.reason);
      else to.close();
    } catch {}
  });
  from.addEventListener("error", () => {
    try {
      to.close(1011, "upstream error");
    } catch {}
  });
}
