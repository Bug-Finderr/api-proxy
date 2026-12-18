import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";

import type { Env } from "../src/env";
import { forwardCloseCode } from "../src/ws";
import { FAKE } from "./fakes";
import { call, credentialSlots, fakeEgress, geo403, limiter, mockUpstream, seed, TOKEN } from "./helpers";

const upgrade = (headers: Record<string, string> = {}) => ({ headers: { upgrade: "websocket", ...headers } });

/** An upstream that accepts the upgrade; `peer` is its far end. */
function socketUpstream(headers?: HeadersInit) {
  const [worker, peer] = Object.values(new WebSocketPair());
  peer.accept({ allowHalfOpen: true });
  return { peer, reply: () => new Response(null, { status: 101, webSocket: worker, headers }) };
}

const closed = (socket: WebSocket) =>
  new Promise<CloseEvent>((resolve) =>
    socket.addEventListener("close", (e) => {
      socket.close(e.code, e.reason); // reciprocate so the initiator's close completes
      resolve(e);
    }),
  );

beforeEach(() => seed());

describe("upgrade routing", () => {
  it.each<{
    name: string;
    path: string;
    headers: Record<string, string>;
    upstream: string;
    key: [string, string | null];
  }>([
    {
      name: "OpenAI by Bearer",
      path: "/v1/responses?model=m",
      headers: { authorization: `Bearer ${TOKEN}` },
      upstream: "https://api.openai.com/v1/responses?model=m",
      key: ["authorization", `Bearer ${FAKE.OPENAI_API_KEY}`],
    },
    {
      name: "OpenAI by browser subprotocol, which is dropped",
      path: "/v1/realtime?model=m",
      headers: { "sec-websocket-protocol": `realtime, openai-insecure-api-key.${TOKEN}, openai-beta.realtime-v1` },
      upstream: "https://api.openai.com/v1/realtime?model=m",
      key: ["authorization", `Bearer ${FAKE.OPENAI_API_KEY}`],
    },
    {
      name: "Gemini Live by ?key=, which carries the real key",
      path: `/ws/Service.BidiGenerateContent?key=${TOKEN}`,
      headers: {},
      upstream: `https://generativelanguage.googleapis.com/ws/Service.BidiGenerateContent?key=${FAKE.GEMINI_API_KEY}`,
      key: ["authorization", null],
    },
    {
      name: "OpenRouter by browser subprotocol",
      path: "/api/alpha/realtime",
      headers: { "sec-websocket-protocol": `openai-insecure-api-key.${TOKEN}` },
      upstream: "https://openrouter.ai/api/alpha/realtime",
      key: ["authorization", `Bearer ${FAKE.OPENROUTER_API_KEY}`],
    },
    {
      name: "OpenRouter by Bearer",
      path: "/api/alpha/realtime",
      headers: { authorization: `Bearer ${TOKEN}` },
      upstream: "https://openrouter.ai/api/alpha/realtime",
      key: ["authorization", `Bearer ${FAKE.OPENROUTER_API_KEY}`],
    },
  ])("$name", async ({ path, headers, upstream, key: [slot, value] }) => {
    const sent = mockUpstream(socketUpstream().reply);
    const res = await call(path, upgrade(headers));
    expect(res.status).toBe(101);
    const [req] = sent;
    expect(req.url).toBe(upstream);
    for (const s of ["authorization", "x-api-key", "x-goog-api-key"])
      expect(req.headers.get(s)).toBe(s === slot ? value : null);
    expect(credentialSlots(req)).not.toContain(TOKEN);
    expect(req.headers.get("sec-websocket-protocol")).toBe(
      path.startsWith("/v1/realtime") ? "realtime, openai-beta.realtime-v1" : null,
    );
  });

  it("echoes the subprotocol the upstream picked", async () => {
    mockUpstream(socketUpstream({ "sec-websocket-protocol": "realtime" }).reply);
    const res = await call(
      "/v1/realtime",
      upgrade({ "sec-websocket-protocol": `realtime, openai-insecure-api-key.${TOKEN}` }),
    );
    expect(res.headers.get("sec-websocket-protocol")).toBe("realtime");
  });
});

describe("upgrade refusals", () => {
  it.each<{ name: string; status: number; headers: Record<string, string>; bindings: Env }>([
    { name: "no token", status: 401, headers: {}, bindings: env },
    { name: "provider out of scope", status: 403, headers: { "x-goog-api-key": "tk-openai-only" }, bindings: env },
    {
      name: "rate limit",
      status: 429,
      headers: { authorization: `Bearer ${TOKEN}` },
      bindings: limiter(async () => ({ success: false })),
    },
  ])("$status for $name, without opening upstream", async ({ status, headers, bindings }) => {
    await seed("tk-openai-only", ["openai"]);
    const sent = mockUpstream();
    const res = await call("/v1/responses", upgrade(headers), bindings);
    expect(res.status).toBe(status);
    expect(sent).toHaveLength(0);
  });

  it("502s when the upstream connect throws", async () => {
    mockUpstream(() => Promise.reject(new Error("refused")));
    expect((await call("/v1/responses", upgrade({ authorization: `Bearer ${TOKEN}` }))).status).toBe(502);
  });
});

describe("geo-403 on upgrade", () => {
  it("retries OpenAI through the US egress DO", async () => {
    mockUpstream(geo403);
    const egress = fakeEgress(socketUpstream().reply);
    const res = await call("/v1/responses", upgrade({ authorization: `Bearer ${TOKEN}` }), egress.env);
    expect(res.status).toBe(101);
    expect(egress.hops[0].jurisdiction).toBe("us");
    expect(egress.hops[0].req.headers.get("authorization")).toBe(`Bearer ${FAKE.OPENAI_API_KEY}`);
  });

  it("never routes Gemini through it", async () => {
    mockUpstream(geo403);
    const egress = fakeEgress(socketUpstream().reply);
    const res = await call(`/ws/Service.BidiGenerateContent?key=${TOKEN}`, upgrade(), egress.env);
    expect(res.status).toBe(403);
    expect(egress.hops).toHaveLength(0);
  });
});

describe("bridge", () => {
  it.each(["upstream", "client"] as const)("carries a %s close code and reason across", async (from) => {
    const upstream = socketUpstream();
    mockUpstream(upstream.reply);
    const res = await call("/v1/responses", upgrade({ authorization: `Bearer ${TOKEN}` }));
    const client = res.webSocket;
    if (!client) throw new Error("no socket");
    client.accept({ allowHalfOpen: true });
    const order: string[] = [];
    const events = [client, upstream.peer].map((s, i) =>
      closed(s).then((e) => {
        order.push(i ? "upstream" : "client");
        return e;
      }),
    );
    (from === "client" ? client : upstream.peer).close(4101, `${from} done`);
    for (const e of await Promise.all(events)) expect([e.code, e.reason]).toEqual([4101, `${from} done`]);
    // The far side reciprocates before the initiator's close completes.
    expect(order).toEqual(from === "client" ? ["upstream", "client"] : ["client", "upstream"]);
  });

  it.each([
    [1000, 1000],
    [4999, 4999],
    [1005, null],
    [1006, null],
    [999, null],
    [5000, null],
  ])("forwards close code %i as %s", (code, forwarded) => {
    expect(forwardCloseCode(code)).toBe(forwarded);
  });
});
