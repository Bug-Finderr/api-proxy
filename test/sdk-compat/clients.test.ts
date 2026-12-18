import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { promisify } from "node:util";

import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import Anthropic from "@anthropic-ai/sdk";
import { googleAI } from "@genkit-ai/google-genai";
import { GoogleGenAI } from "@google/genai";
import { ChatAnthropic } from "@langchain/anthropic";
import { ChatGoogleGenerativeAI } from "@langchain/google-genai";
import { ChatOpenAI } from "@langchain/openai";
import { generateText } from "ai";
import { genkit } from "genkit";
import OpenAI from "openai";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";

import { FAKE } from "../fakes.ts";
import { startUpstream, startWorker } from "./mock.ts";

// No client may fall back to a real key from the environment.
for (const name of Object.keys(process.env)) if (name.endsWith("_API_KEY")) delete process.env[name];

const TOKEN = "tk-sdk-compat-test";
let upstream: Awaited<ReturnType<typeof startUpstream>>;
let worker: Awaited<ReturnType<typeof startWorker>>;

beforeAll(async () => {
  upstream = await startUpstream();
  worker = await startWorker(upstream.url, TOKEN);
});
afterAll(async () => {
  await worker?.dispose();
  await upstream?.close();
});

const bearer = (key: string) => ["authorization", `Bearer ${key}`] as const;
const OPENAI = bearer(FAKE.OPENAI_API_KEY);
const ANTHROPIC = ["x-api-key", FAKE.ANTHROPIC_API_KEY] as const;
const GEMINI = ["x-goog-api-key", FAKE.GEMINI_API_KEY] as const;
const OPENROUTER = bearer(FAKE.OPENROUTER_API_KEY);
const SLOTS = ["authorization", "x-api-key", "x-goog-api-key"];
const GEMINI_PATH = "/v1beta/models/gemini-2.5-flash:generateContent";

const user = (content: string) => [{ role: "user" as const, content }];
const openai = (base: string) => new OpenAI({ baseURL: base, apiKey: TOKEN, maxRetries: 0 });
const anthropic = (base: string) => new Anthropic({ baseURL: base, apiKey: TOKEN, maxRetries: 0 });
const chat = (path: string) => async (url: string, ask: string) =>
  (await openai(url + path).chat.completions.create({ model: "m", messages: user(ask) })).choices[0]?.message.content;
const messages = (path: string) => async (url: string, ask: string) => {
  const reply = await anthropic(url + path).messages.create({ model: "m", max_tokens: 8, messages: user(ask) });
  return reply.content.map((block) => (block.type === "text" ? block.text : "")).join("");
};

const python = `.venv/${process.platform === "win32" ? "Scripts/python.exe" : "bin/python"}`;
const py = (name: string) => async (url: string, ask: string) => {
  if (!existsSync(python)) throw new Error("no .venv: uv venv && uv pip install -r test/sdk-compat/requirements.txt");
  const env = { ...process.env, PROXY_URL: url, PROXY_TOKEN: TOKEN };
  const { stdout } = await promisify(execFile)(python, ["test/sdk-compat/clients.py", name, ask], { env });
  return stdout.trim().split("\n").at(-1);
};

// One case per client library: it asks through the proxy and must get the mock's "hi" back, while the
// upstream sees the real key in the provider's slot, no other credential, and never the proxy token.
const CASES: {
  name: string;
  path: string;
  key: readonly [string, string];
  run: (url: string, ask: string) => Promise<string | null | undefined>;
}[] = [
  { name: "openai", path: "/v1/chat/completions", key: OPENAI, run: chat("/v1") },
  {
    name: "openai stream",
    path: "/v1/chat/completions",
    key: OPENAI,
    run: async (url, ask) => {
      let text = "";
      const stream = await openai(`${url}/v1`).chat.completions.create({
        model: "m",
        stream: true,
        messages: user(ask),
      });
      for await (const chunk of stream) text += chunk.choices[0]?.delta.content ?? "";
      return text;
    },
  },
  { name: "@anthropic-ai/sdk", path: "/v1/messages", key: ANTHROPIC, run: messages("") },
  {
    name: "@anthropic-ai/sdk stream",
    path: "/v1/messages",
    key: ANTHROPIC,
    run: (url, ask) =>
      anthropic(url)
        .messages.stream({ model: "m", max_tokens: 8, messages: user(ask) })
        .finalText(),
  },
  {
    name: "@google/genai",
    path: "/v1/models/gemini-2.5-flash:generateContent",
    key: GEMINI,
    run: async (url, ask) =>
      (
        await new GoogleGenAI({ apiKey: TOKEN, httpOptions: { baseUrl: url } }).models.generateContent({
          model: "gemini-2.5-flash",
          contents: ask,
        })
      ).text,
  },
  {
    name: "@google/genai stream",
    path: "/v1/models/gemini-2.5-flash:streamGenerateContent?alt=sse",
    key: GEMINI,
    run: async (url, ask) => {
      let text = "";
      const ai = new GoogleGenAI({ apiKey: TOKEN, httpOptions: { baseUrl: url } });
      for await (const chunk of await ai.models.generateContentStream({ model: "gemini-2.5-flash", contents: ask }))
        text += chunk.text ?? "";
      return text;
    },
  },
  {
    name: "openai to Gemini",
    path: "/v1beta/openai/chat/completions",
    key: bearer(FAKE.GEMINI_API_KEY),
    run: chat("/v1beta/openai"),
  },
  { name: "openai to OpenRouter", path: "/api/v1/chat/completions", key: OPENROUTER, run: chat("/api/v1") },
  { name: "@anthropic-ai/sdk to OpenRouter", path: "/api/v1/messages", key: OPENROUTER, run: messages("/api") },
  {
    name: "ai-sdk openai",
    path: "/v1/chat/completions",
    key: OPENAI,
    run: async (url, ask) =>
      (await generateText({ model: createOpenAI({ baseURL: `${url}/v1`, apiKey: TOKEN }).chat("m"), prompt: ask }))
        .text,
  },
  {
    name: "ai-sdk anthropic",
    path: "/v1/messages",
    key: ANTHROPIC,
    run: async (url, ask) =>
      (
        await generateText({
          model: createAnthropic({ baseURL: `${url}/v1`, apiKey: TOKEN })("m"),
          prompt: ask,
          maxOutputTokens: 8,
        })
      ).text,
  },
  {
    name: "ai-sdk google",
    path: GEMINI_PATH,
    key: GEMINI,
    run: async (url, ask) => {
      const google = createGoogleGenerativeAI({ baseURL: `${url}/v1beta`, apiKey: TOKEN });
      return (await generateText({ model: google("gemini-2.5-flash"), prompt: ask })).text;
    },
  },
  {
    name: "langchain openai",
    path: "/v1/chat/completions",
    key: OPENAI,
    run: async (url, ask) =>
      (
        await new ChatOpenAI({
          model: "m",
          apiKey: TOKEN,
          configuration: { baseURL: `${url}/v1` },
          maxRetries: 0,
        }).invoke(ask)
      ).text,
  },
  {
    name: "langchain anthropic",
    path: "/v1/messages",
    key: ANTHROPIC,
    run: async (url, ask) =>
      (await new ChatAnthropic({ model: "m", apiKey: TOKEN, anthropicApiUrl: url, maxRetries: 0 }).invoke(ask)).text,
  },
  {
    name: "langchain google",
    path: GEMINI_PATH,
    key: GEMINI,
    run: async (url, ask) =>
      (await new ChatGoogleGenerativeAI({ model: "gemini-2.5-flash", apiKey: TOKEN, baseUrl: url }).invoke(ask)).text,
  },
  {
    name: "genkit",
    path: GEMINI_PATH,
    key: GEMINI,
    run: async (url, ask) => {
      const ai = genkit({ plugins: [googleAI({ apiKey: TOKEN, baseUrl: url })] });
      return (await ai.generate({ model: googleAI.model("gemini-2.5-flash"), prompt: ask })).text;
    },
  },
  { name: "python instructor", path: "/v1/chat/completions", key: OPENAI, run: py("instructor") },
  { name: "python litellm", path: "/v1/chat/completions", key: OPENAI, run: py("litellm") },
  {
    name: "python litellm to OpenRouter",
    path: "/api/v1/chat/completions",
    key: OPENROUTER,
    run: py("litellm to OpenRouter"),
  },
  { name: "python pydantic-ai", path: "/v1/chat/completions", key: OPENAI, run: py("pydantic-ai") },
  { name: "python llama-index openai", path: "/v1/chat/completions", key: OPENAI, run: py("llama-index openai") },
  { name: "python llama-index anthropic", path: "/v1/messages", key: ANTHROPIC, run: py("llama-index anthropic") },
  { name: "python llama-index google-genai", path: GEMINI_PATH, key: GEMINI, run: py("llama-index google-genai") },
];

describe.concurrent("client libraries", () => {
  it.for(CASES)("$name", async ({ name, path, key: [slot, value], run }) => {
    const ask = `[case:${name}]`; // finds this case's request among concurrent ones
    expect(await run(worker.url, ask)).toBe("hi");
    const sent = upstream.find(ask);
    expect(sent?.path).toBe(path);
    for (const s of SLOTS) expect(sent?.headers[s]).toBe(s === slot ? value : undefined);
    expect(JSON.stringify(sent)).not.toContain(TOKEN);
  });
});

/** Open a socket through the proxy, send one frame and resolve with the echo. */
function echo(path: string, frame: string | Uint8Array, headers?: Record<string, string>) {
  return new Promise<{ data: Buffer; isBinary: boolean }>((resolve, reject) => {
    const socket = new WebSocket(worker.url.replace(/^http/, "ws") + path, { headers });
    socket.on("open", () => socket.send(frame));
    socket.on("message", (data: Buffer, isBinary) => {
      socket.close();
      resolve({ data, isBinary });
    });
    socket.on("error", reject);
  });
}

describe("WebSockets", () => {
  it("bridges OpenAI frames with the real key in the handshake", async () => {
    const { data } = await echo("/v1/responses?case=ws-openai", "ping", { authorization: `Bearer ${TOKEN}` });
    expect(data.toString()).toBe("ping");
    const sent = upstream.find("case=ws-openai");
    expect(sent?.headers.authorization).toBe(`Bearer ${FAKE.OPENAI_API_KEY}`);
    expect(JSON.stringify(sent)).not.toContain(TOKEN);
  });

  it("bridges Gemini Live with the real key in the query", async () => {
    await echo(`/ws/Service.BidiGenerateContent?case=ws-gemini&key=${TOKEN}`, "ping");
    const sent = upstream.find("case=ws-gemini");
    expect(sent?.path).toBe(`/ws/Service.BidiGenerateContent?case=ws-gemini&key=${FAKE.GEMINI_API_KEY}`);
    expect(sent?.headers.authorization).toBeUndefined();
  });

  it("keeps binary frames byte for byte", async () => {
    const frame = Uint8Array.from([0, 1, 127, 128, 255]);
    const { data, isBinary } = await echo("/v1/responses", frame, { authorization: `Bearer ${TOKEN}` });
    expect(isBinary).toBe(true);
    expect([...data]).toEqual([...frame]);
  });

  it("refuses an unknown token at the handshake", async () => {
    await expect(echo("/v1/responses?case=ws-refused", "ping", { authorization: "Bearer tk-unknown" })).rejects.toThrow(
      /401/,
    );
    expect(upstream.find("case=ws-refused")).toBeUndefined();
  });
});
