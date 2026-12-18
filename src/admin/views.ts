import { html, raw } from "hono/html";

import type { Provider } from "../providers";
import type { TokenRow } from "../tokens";

// SRI pins the CDN script: update the URL and hash together.
export const HTMX = "https://unpkg.com/htmx.org@2.0.11/dist/htmx.min.js";
const HTMX_SRI = "sha384-2OatzQy1H+Zd/IIrjr1TcuDGqLXeHhbooAyJY1KdQMKnr4LZ22k31GBLdYKHmVjg";

const STYLE = `
:root{color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;background:#0b0b10;color:#e7e7ea;font:14px/1.5 ui-sans-serif,system-ui,sans-serif}
.wrap{max-width:920px;margin:0 auto;padding:28px 20px}
h1{font-size:20px;font-weight:600;margin:0 0 20px}
.card{background:#15151c;border:1px solid #24242e;border-radius:12px;padding:18px;margin:0 0 18px}
.card h2{font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#9a9aa6;margin:0 0 14px}
label{display:block;font-size:12px;color:#9a9aa6;margin:0 0 4px}
input[type=text],input[type=password],input[type=datetime-local]{width:100%;background:#0e0e14;border:1px solid #2a2a36;border-radius:8px;color:#e7e7ea;padding:9px 11px;font:inherit}
.row{display:flex;gap:12px;flex-wrap:wrap;align-items:flex-end}
.row>div{flex:1;min-width:160px}
.checks{display:flex;flex-wrap:wrap;gap:14px;margin:12px 0}
.checks label{display:flex;align-items:center;gap:6px;color:#cfcfd6;margin:0}
button{background:#5b5bd6;color:#fff;border:1px solid transparent;border-radius:8px;padding:5px 10px;font:inherit;font-weight:600;cursor:pointer}
.bar{display:flex;justify-content:space-between;align-items:center;margin:0 0 20px}
.bar h1{margin:0}
button.ghost,a.ghost{background:transparent;border:1px solid #2a2a36;border-radius:8px;color:#cfcfd6;padding:5px 10px;font:inherit;font-weight:500;display:inline-flex;align-items:center;text-decoration:none;cursor:pointer}
.scroll{overflow-x:auto}
table{width:100%;border-collapse:collapse}
th{text-align:left;font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:#8e8e9a;padding:0 8px 10px;font-weight:600;white-space:nowrap}
td{padding:10px 8px;border-top:1px solid #20202a;vertical-align:middle}
.mono{font-family:ui-monospace,monospace}
.pill{display:inline-block;font-size:11px;padding:2px 8px;border-radius:999px;margin-right:4px}
.openai{background:#0c3b2e;color:#74e0bb}.anthropic{background:#3a2740;color:#d6a6ec}.gemini{background:#10325c;color:#86b7f5}.openrouter{background:#2a2a3a;color:#c4c4f2}
.muted{color:#8e8e9a}
.disabled td{color:#8e8e9a}.disabled .pill{filter:grayscale(1)}
tr.empty:not(:only-child){display:none}
.notice{background:#0c2e1f;border:1px solid #1c5c3e;border-radius:8px;padding:12px;margin:0 0 14px}
.notice code{display:block;background:#04140c;padding:8px 10px;border-radius:6px;margin-top:6px;word-break:break-all}
.copy{cursor:pointer}
.copy.copied::after{content:"✓";float:right;color:#74e0bb}
.edit{background:none;border:0;padding:0;font:inherit;cursor:pointer;width:170px;text-align:left}
tr.htmx-request button{opacity:.5}
.edit:hover{text-decoration:underline dotted}
td input[type=datetime-local]{width:170px;padding:4px 6px;font-size:12px}
.danger{color:#f08a8a;border-color:#5c2a2a}
@media (pointer:coarse){input[type=text],input[type=password],input[type=datetime-local],td input[type=datetime-local]{font-size:16px;min-height:44px}button,a.ghost,.checks label{min-height:44px}.checks{row-gap:0}}
`;

const page = (body: unknown) =>
  html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width,initial-scale=1" />
        <meta name="htmx-config" content='{"allowEval":false}' />
        <title>api-proxy admin</title>
        <style>
          ${raw(STYLE)}
        </style>
        <script src="${HTMX}" integrity="${HTMX_SRI}" crossorigin="anonymous"></script>
        <script src="/admin/app.js"></script>
      </head>
      <body>
        <div class="wrap">${body}</div>
      </body>
    </html>`;

// Display name, and the base URL (relative to the proxy origin) for each kind of client.
const PROVIDER_UI: Record<Provider, { name: string; urls: [client: string, path: string][] }> = {
  openai: { name: "OpenAI", urls: [["OpenAI", "/v1"]] },
  anthropic: { name: "Anthropic", urls: [["Anthropic", ""]] },
  gemini: {
    name: "Gemini",
    urls: [
      ["Gemini", ""],
      ["Gemini, OpenAI SDK", "/v1beta/openai"],
    ],
  },
  openrouter: {
    name: "OpenRouter",
    urls: [
      ["OpenRouter, OpenAI SDK", "/api/v1"],
      ["OpenRouter, Anthropic SDK", "/api"],
    ],
  },
};

const pill = (p: Provider) => html`<span class="pill ${p}">${PROVIDER_UI[p].name}</span>`;

// app.js localizes this UTC fallback after every settle.
const localTime = (iso?: string) =>
  iso ? html`<time datetime="${iso}">${iso.slice(0, 16).replace("T", " ")} UTC</time>` : "never";

export const tokenRow = (r: TokenRow) => {
  const expired = !!r.expiresAt && Date.parse(r.expiresAt) <= Date.now();
  const active = r.status === "active";
  return html`<tr
    id="tok-${r.hash}"
    class="${!active || expired ? "disabled" : ""}"
    hx-target="closest tr"
    hx-swap="outerHTML"
    hx-indicator="closest tr"
  >
    <td class="mono">${r.label}</td>
    <td class="mono muted">…${r.last4}</td>
    <td>${r.providers.map(pill)}</td>
    <td class="muted">${r.status}</td>
    <td>
      <button class="edit ${expired ? "danger" : "muted"}" title="edit expiry" data-iso="${r.expiresAt ?? ""}">
        ${expired ? "expired" : localTime(r.expiresAt)}
      </button>
      <input
        type="datetime-local"
        name="expiresAt"
        aria-label="expiry"
        style="display:none"
        hx-put="/admin/api/tokens/${r.hash}"
        hx-trigger="commit"
      />
    </td>
    <td class="muted">${localTime(r.lastUsed)}</td>
    <td style="text-align:right;white-space:nowrap">
      <button
        class="ghost"
        hx-put="/admin/api/tokens/${r.hash}"
        hx-vals='{"status":"${active ? "disabled" : "active"}"}'
      >
        ${active ? "disable" : "enable"}
      </button>
      <button class="ghost danger" hx-delete="/admin/api/tokens/${r.hash}" hx-confirm="Delete this token?">
        delete
      </button>
    </td>
  </tr>`;
};

export const tokenTable = (rows: TokenRow[]) =>
  html`<div class="scroll">
    <table>
      <thead>
        <tr>
          <th>Label</th>
          <th>Token</th>
          <th>Providers</th>
          <th>Status</th>
          <th>Expires</th>
          <th>Last used</th>
          <th></th>
        </tr>
      </thead>
      <tbody id="rows" hx-sync="#tokens:replace">
        <tr class="empty">
          <td colspan="7" class="muted">No tokens yet.</td>
        </tr>
        ${rows.map(tokenRow)}
      </tbody>
    </table>
  </div>`;

export const createdNotice = (token: string, row: TokenRow, origin: string) =>
  html`<div class="notice">
      Token created. Click to copy - it is shown only once:
      <code class="mono copy">${token}</code>
      <div class="muted" style="margin-top:8px">
        Base URLs:
        ${row.providers.flatMap((p) =>
          PROVIDER_UI[p].urls.map(
            ([client, path]) => html`<div>${client} <code class="mono copy">${origin}${path}</code></div>`,
          ),
        )}
      </div>
    </div>
    <template
      ><tbody hx-swap-oob="afterbegin:#rows">
        ${tokenRow(row)}
      </tbody></template
    >`;

export const loginPage = () =>
  page(
    html`<h1>api-proxy admin</h1>
      <div class="card">
        <h2>Sign in</h2>
        <!-- method=post keeps the password out of the URL if htmx fails to load. -->
        <form method="post" hx-post="/admin/login" hx-swap="none">
          <label for="password">Admin password</label>
          <input type="password" id="password" name="password" autocomplete="off" />
          <div style="margin-top:12px"><button type="submit">Sign in</button></div>
          <div id="login-error" class="danger" style="margin-top:10px"></div>
        </form>
      </div>`,
  );

export const dashboardPage = (providers: Provider[]) =>
  page(
    html`<div class="bar">
        <h1>api-proxy admin</h1>
        <a class="ghost" href="/admin/logout">sign out</a>
      </div>
      <div id="flash" class="danger" style="margin:0 0 14px"></div>
      <div class="card">
        <h2>Add token</h2>
        <form
          id="add"
          method="post"
          action="/admin/api/tokens"
          hx-post="/admin/api/tokens"
          hx-sync="#tokens:replace"
          hx-target="#created"
          hx-swap="innerHTML"
        >
          <div class="row">
            <div>
              <label for="label">Label</label>
              <input type="text" id="label" name="label" placeholder="alice-laptop" required />
            </div>
            <div>
              <label for="token">Token (blank = generate)</label>
              <input type="text" id="token" name="token" placeholder="auto" autocomplete="off" />
            </div>
            <div>
              <label for="expiresAt">Expires (optional)</label>
              <input type="datetime-local" id="expiresAt" name="expiresAt" />
            </div>
          </div>
          <div class="checks">
            ${providers.map(
              (p, i) =>
                html`<label
                  ><input type="checkbox" name="providers" value="${p}" ${i === 0 ? "checked" : ""} />
                  ${PROVIDER_UI[p].name}</label
                >`,
            )}
          </div>
          <button type="submit">Add</button>
        </form>
        <div id="created" style="margin-top:14px"></div>
      </div>
      <div class="card">
        <h2>Tokens</h2>
        <div id="tokens" hx-sync="this:drop" hx-get="/admin/api/tokens" hx-trigger="load, poll">Loading…</div>
      </div>`,
  );
