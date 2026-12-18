# api-proxy

https://github.com/user-attachments/assets/beb7bf5b-acd5-415d-8c3f-16b62f3f8b5c

A Cloudflare Worker that puts OpenAI, Anthropic, Google Gemini and OpenRouter behind revocable proxy tokens. Clients keep their usual SDK and change only the base URL and key; the Worker checks the token and swaps in the real provider key, which never leaves Cloudflare.

## Use it

| Client                               | Base URL                                 |
| ------------------------------------ | ---------------------------------------- |
| OpenAI SDK                           | `https://<worker>/v1`                    |
| Anthropic SDK                        | `https://<worker>`                       |
| Google `@google/genai`               | `httpOptions.baseUrl = https://<worker>` |
| Gemini through the OpenAI SDK        | `https://<worker>/v1beta/openai`         |
| OpenRouter through the OpenAI SDK    | `https://<worker>/api/v1`                |
| OpenRouter through the Anthropic SDK | `https://<worker>/api`                   |

The API key is always the proxy token.

```python
from openai import OpenAI

client = OpenAI(base_url="https://<worker>/api/v1", api_key="<proxy-token>")
client.chat.completions.create(
    model="openai/gpt-5.6-luna", messages=[{"role": "user", "content": "Hello"}])
```

Browsers can call the proxy directly (CORS is on). Provider-specific browser opt-ins still apply, such as Anthropic's `dangerouslyAllowBrowser`.

| WebSocket API    | URL                                                  | Token goes in                                                               |
| ---------------- | ---------------------------------------------------- | --------------------------------------------------------------------------- |
| OpenAI Realtime  | `wss://<worker>/v1/realtime?model=…`                 | Bearer header, or `openai-insecure-api-key.<token>` subprotocol in browsers |
| OpenAI Responses | `wss://<worker>/v1/responses`                        | Bearer header                                                               |
| Gemini Live      | `wss://<worker>/ws/…BidiGenerateContent?key=<token>` | `?key=` query                                                               |

A socket is checked when it connects; revoking a token stops new connections, not open ones. [The architecture](docs/architecture.md) covers routing, key handling and consistency.

## Set up

Needs [Bun](https://bun.sh) and Node 26+.

```bash
bun install
bunx wrangler login
bunx wrangler kv namespace create api-proxy-tokens   # put the id in wrangler.toml
bunx wrangler secret put ADMIN_SECRET
bunx wrangler secret put OPENROUTER_API_KEY          # and/or OPENAI, ANTHROPIC, GEMINI
bun run deploy
```

A provider without a key answers 501, and the dashboard doesn't offer it. For local runs, copy `.dev.vars.example` to `.dev.vars` and run `bun run dev`.

## Manage tokens

Open `https://<worker>/admin` and sign in with `ADMIN_SECRET`.

- Create a generated or custom token with a label, providers and an optional expiry. The token is shown once, with the base URL for each client.
- Edit the expiry, disable or delete a token. Changes can take a minute or more to reach other Cloudflare locations; rotate the provider key to cut access everywhere at once.
- Each token gets 100 requests per 60 seconds per location (`[[ratelimits]]` in `wrangler.toml`). This is loose abuse control, not a quota.

KV stores token hashes and metadata, never usable tokens. Don't host the Worker on an `*.openai.azure.com` or `*.cognitiveservices.azure.com` domain: OpenAI clients switch to Azure auth there.

## Develop

```bash
uv venv && uv pip install -r test/clients/requirements.txt   # Python client tests
bun run test    # workerd unit tests + real client libraries against a mock upstream
bun run tidy    # lint, format, typecheck, test
```

Tests use fake keys and a mock upstream, never a live provider.

## Cost

Admin token writes and the OpenAI geo-block fallback each add a [Durable Object request](https://developers.cloudflare.com/durable-objects/platform/pricing/) to the Worker request. Provider usage is billed by the provider.

## License

[Apache-2.0](LICENSE). Issues are welcome; external pull requests are closed automatically.
