import http from "node:http";

import { unstable_startWorker } from "wrangler";
import { WebSocketServer } from "ws";

import { FAKE } from "../fakes.ts";

export interface Captured {
  path: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

const anthropicMessage = {
  id: "m",
  type: "message",
  role: "assistant",
  model: "m",
  usage: { input_tokens: 1, output_tokens: 1 },
};

// A minimal valid reply in each API's shape, always saying "hi".
function reply(path: string, body: string, res: http.ServerResponse): void {
  const anthropic = path.includes("/messages");
  const gemini = path.includes(":generateContent") || path.includes(":streamGenerateContent");
  if (!(/"stream"\s*:\s*true/.test(body) || path.includes("alt=sse"))) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify(
        anthropic
          ? { ...anthropicMessage, content: [{ type: "text", text: "hi" }], stop_reason: "end_turn" }
          : gemini
            ? { candidates: [{ content: { role: "model", parts: [{ text: "hi" }] }, finishReason: "STOP" }] }
            : {
                id: "c",
                object: "chat.completion",
                created: 0,
                model: "m",
                choices: [{ index: 0, message: { role: "assistant", content: "hi" }, finish_reason: "stop" }],
              },
      ),
    );
    return;
  }
  res.writeHead(200, { "content-type": "text/event-stream" });
  const events = anthropic
    ? [
        { type: "message_start", message: { ...anthropicMessage, content: [] } },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "hi" } },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } },
        { type: "message_stop" },
      ].map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)
    : gemini
      ? [`data: {"candidates":[{"content":{"role":"model","parts":[{"text":"hi"}]},"finishReason":"STOP"}]}\n\n`]
      : [
          `data: {"id":"c","object":"chat.completion.chunk","created":0,"model":"m","choices":[{"index":0,"delta":{"role":"assistant","content":"hi"},"finish_reason":null}]}\n\n`,
          `data: {"id":"c","object":"chat.completion.chunk","created":0,"model":"m","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n`,
          "data: [DONE]\n\n",
        ];
  res.end(events.join(""));
}

/** A fake provider for every API at once; WebSocket upgrades echo each frame back. */
export async function startUpstream() {
  const captured: Captured[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString();
      captured.push({ path: req.url ?? "", headers: req.headers, body });
      reply(req.url ?? "", body, res);
    });
  });
  new WebSocketServer({ server }).on("connection", (socket, req) => {
    captured.push({ path: req.url ?? "", headers: req.headers, body: "" });
    socket.on("message", (data, isBinary) => socket.send(data, { binary: isBinary }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  return {
    url: `http://127.0.0.1:${address.port}`,
    /** The last request whose path or body contains `marker`. */
    find: (marker: string) => captured.findLast((c) => c.path.includes(marker) || c.body.includes(marker)),
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

/** The real Worker on a random local port, with fake keys and every provider pointed at `upstream`. */
export async function startWorker(upstream: string, token: string) {
  const bindings = Object.fromEntries(
    Object.entries({
      ...FAKE,
      OPENAI_UPSTREAM: upstream,
      ANTHROPIC_UPSTREAM: upstream,
      GEMINI_UPSTREAM: upstream,
      OPENROUTER_UPSTREAM: upstream,
    }).map(([name, value]) => [name, { type: "plain_text" as const, value }]),
  );
  const worker = await unstable_startWorker({
    config: "wrangler.toml",
    bindings,
    dev: { remote: false, server: { hostname: "127.0.0.1", port: 0 }, persist: false, watch: false, inspector: false },
  });
  const url = (await worker.url).origin;
  // Seed the token through the admin API, the way an operator creates one.
  const login = await fetch(`${url}/admin/login`, {
    method: "POST",
    body: new URLSearchParams({ password: FAKE.ADMIN_SECRET }),
  });
  const cookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
  const providers = ["openai", "anthropic", "gemini", "openrouter"].map((p) => ["providers", p]);
  const seeded = await fetch(`${url}/admin/api/tokens`, {
    method: "POST",
    headers: { cookie },
    body: new URLSearchParams([["label", "sdk-compat"], ["token", token], ...providers]),
  });
  if (!seeded.ok) throw new Error(`seeding the token failed: ${seeded.status}`);
  return { url, dispose: () => worker.dispose() };
}
