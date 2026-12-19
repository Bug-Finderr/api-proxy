import { html, raw } from "hono/html";

import type { Provider } from "../providers";
import type { TokenRow } from "../tokens";

// SRI pins the CDN script: update the URL and hash together.
export const HTMX = "https://unpkg.com/htmx.org@2.0.11/dist/htmx.min.js";
const HTMX_SRI = "sha384-2OatzQy1H+Zd/IIrjr1TcuDGqLXeHhbooAyJY1KdQMKnr4LZ22k31GBLdYKHmVjg";

const STYLE = `
:root{color-scheme:dark;--bg:#0b0b10;--card:#15151c;--field:#0e0e14;--line:#24242e;--edge:#30303c;--ink:#e7e7ea;--soft:#c9c9d1;--q:#9a9aa6;--acc:#5b5bd6;--ring:#a5a5f5;--red:#f08a8a;--red-bg:#3a1d22;--ok:#74e0bb;--ok-bg:#0f2b21;--h:32px}
*{box-sizing:border-box}
[hidden]{display:none!important}
body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.45 ui-sans-serif,system-ui,sans-serif}
.wrap{max-width:1040px;margin:0 auto;padding:28px 20px}
.wrap.narrow{max-width:460px}
.bar{display:flex;justify-content:space-between;align-items:center;gap:12px;margin:0 0 20px}
h1{font-size:20px;font-weight:600;margin:0 0 20px}
.bar h1{margin:0}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:0 20px 20px;margin:0 0 18px}
.card>h2{font-size:15px;font-weight:600;margin:0 -20px 18px;padding:12px 20px;background:#1c1c26;border-bottom:1px solid var(--line);border-radius:11px 11px 0 0}
label{display:block;font-size:13px;color:var(--q);margin:0 0 6px}
input,select{height:var(--h);width:100%;background:var(--field);border:1px solid var(--edge);border-radius:8px;color:var(--ink);padding:0 10px;font:inherit}
input::placeholder{color:#8a8a96}
[aria-invalid=true],[aria-invalid=true]:focus-visible{border-color:var(--red);outline-color:var(--red)}
:focus-visible{outline:2px solid var(--ring);outline-offset:2px}
input:focus-visible,select:focus-visible{outline-offset:0;border-color:var(--acc)}
button,.btn{height:var(--h);display:inline-flex;align-items:center;justify-content:center;padding:0 12px;border:1px solid transparent;border-radius:8px;background:var(--acc);color:#fff;font:inherit;font-weight:600;white-space:nowrap;text-decoration:none;cursor:pointer}
.ghost{background:transparent;border-color:var(--edge);color:var(--soft);font-weight:500}
.danger{background:var(--red-bg);color:var(--red);font-weight:500}
.err{color:var(--red);margin:12px 0 0}
.err:empty{display:none}
.q{color:var(--q)}
.mono{font-family:ui-monospace,"Cascadia Code",monospace}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.fields{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}
.pair{display:flex;gap:8px}
.pair input{display:none}
.pair:has(option[value=date]:checked) select{width:auto}
.pair:has(option[value=date]:checked) input{display:block;flex:1;min-width:0}
.foot{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px 16px;margin-top:14px}
.checks{display:flex;flex-wrap:wrap;gap:0 18px;border:0;margin:0;padding:0;border-radius:8px}
.checks[aria-invalid=true]{outline:1px solid var(--red);outline-offset:4px}
.checks label{display:inline-flex;align-items:center;gap:8px;height:var(--h);margin:0;color:var(--soft);font-size:14px;cursor:pointer;border-radius:6px}
.checks input{width:16px;height:16px;margin:0;accent-color:var(--acc)}
.checks input:focus-visible{outline:0}
.checks label:has(:focus-visible){outline:2px solid var(--ring);outline-offset:2px}
.notice{margin-top:18px;padding:14px 16px;background:#0c2e1f;border:1px solid #2a6b4f;border-radius:10px}
.notice h3{margin:0;font-size:15px;font-weight:600;color:var(--ok)}
.notice p{margin:2px 0 12px;color:var(--soft)}
.notice h4{margin:14px 0 0;font-size:13px;font-weight:500;color:var(--q)}
.url span{display:block;margin:8px 0 4px;font-size:13px;color:var(--soft)}
.val{display:flex;background:#04140c;border:1px solid #1d4a37;border-radius:8px}
.val code{flex:1;min-width:0;align-self:center;padding:7px 10px;overflow-wrap:anywhere;font-size:13px;color:var(--soft)}
.val.main code{font-size:14px;font-weight:600;color:var(--ink)}
.val .copy{height:auto;min-height:var(--h);min-width:76px;margin:-1px -1px -1px 0;border:0;border-left:1px solid #1d4a37;border-radius:0 8px 8px 0}
.copy.copied{background:var(--ok-bg);color:var(--ok)}
.done{display:flex;justify-content:flex-end;margin-top:14px;padding-top:12px;border-top:1px solid #2a6b4f}
#tokens{container-type:inline-size}
table{width:100%;border-collapse:collapse}
th{text-align:left;font-size:12px;font-weight:500;color:var(--q);padding:8px 10px;white-space:nowrap;background:#1a1a22}
td{padding:8px 10px;border-top:1px solid var(--line);vertical-align:middle}
#rows>tr:nth-child(even of [id])>td{background:#18181f}
td.prov{width:170px}
.id{display:flex;align-items:last baseline;gap:8px}
.label{font-weight:500;overflow:hidden;overflow-wrap:anywhere;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2}
.last4{flex:none;font-size:12px;color:var(--q)}
tr.off .label{color:var(--q)}
.chips{display:flex;flex-wrap:wrap;gap:4px}
.chip,.state{font-size:12px;white-space:nowrap}
.chip{padding:2px 7px;border-radius:6px;background:#20202a;color:#c4c4cc}
.state{display:inline-block;padding:3px 10px;border-radius:999px;font-weight:500}
.state.active{background:var(--ok-bg);color:var(--ok)}
.state.disabled{background:#262630;color:#b8b8c2}
.state.expired{background:var(--red-bg);color:var(--red)}
td.exp,td.used{white-space:nowrap;color:var(--soft)}
td.exp{width:164px}
/* Touch inputs are 16px, so the date field needs more; this stays above the narrow layout's width:auto. */
@media (pointer:coarse){td.exp{width:180px}}
button.when{gap:6px;padding:0;background:none;border:0;color:inherit;font-weight:400}
button.when svg{width:13px;height:13px;color:var(--q)}
button.when:hover,button.when:hover svg{color:var(--ink)}
/* Room for the date field and the busy labels, so no column moves while a row is edited. */
td.act{width:198px;text-align:right;white-space:nowrap}
td.act button+button{margin-left:6px}
td.act .ghost{min-width:76px}
td.more{display:none}
button.more{width:28px;padding:0;background:none;border:0;color:var(--soft)}
button.more svg{width:16px;height:16px;transition:transform .15s}
tr.open button.more svg{transform:rotate(90deg)}
#rows>tr.new>td{animation:land 2s ease-out}
@keyframes land{from{background:#24244a}}
tr.empty td{padding:18px 10px}
tr.empty:not(:only-child){display:none}
tr.strip>td{padding:10px 12px;border-left:3px solid var(--red);background:#1a1418}
.strip-in{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px 16px}
tr.strip.error .strip-in{color:var(--red)}
.strip-in span:last-child{display:flex;gap:6px}
@container (max-width:759px){
thead{display:none}
table,tbody,tr.empty,tr.strip,tr.empty td,tr.strip td{display:block}
#rows>tr[id]{display:grid;grid-template-columns:minmax(0,1fr) 76px 28px;align-items:center;column-gap:10px;padding:0 10px;border-top:1px solid var(--line)}
#rows>tr:nth-child(even of [id]){background:#18181f}
#rows>tr[id]>td{border:0;padding:0}
#rows>tr:nth-child(1 of [id]),tr.empty td{border-top:0}
#rows>tr[id]>td.name{grid-row:1;padding:12px 0;cursor:pointer}
.last4{display:none}
tr.open .label{display:block}
tr.open .last4{display:inline}
td.status{grid-row:1;grid-column:2}
td.more{display:block;grid-row:1;grid-column:3}
td.prov,td.exp,td.used,td.act{display:none;grid-column:1/-1;width:auto}
tr.open>td.prov,tr.open>td.exp,tr.open>td.used{display:flex;align-items:center;min-height:var(--h)}
td[data-l]::before{content:attr(data-l);flex:none;width:7.5em;color:var(--q)}
#rows>tr.open>td.act{display:flex;gap:8px;padding:8px 0 14px}
td.act button{flex:1}
td.act button+button{margin-left:0}
}
@container (min-width:560px) and (max-width:759px){
#rows>tr[id]{grid-template-columns:minmax(0,1fr) minmax(0,290px) 76px 28px}
#rows .last4{display:inline}
#rows>tr[id]>td.prov{display:block;min-height:0;grid-row:1;grid-column:2}
td.exp input{max-width:200px}
#rows>tr[id]>td.prov::before{content:none}
td.status{grid-column:3}
td.more{grid-column:4}
td.act button{flex:0 1 160px}
}
.signin input,.signin button{height:44px}
.signin button{width:100%;margin-top:14px}
.note{margin:0;color:var(--soft)}
@media (max-width:600px){.fields{grid-template-columns:minmax(0,1fr)}.checks{display:grid;grid-template-columns:1fr 1fr;width:100%}.foot button{width:100%}}
@media (pointer:coarse){:root{--h:44px}input,select{font-size:16px}}
@media (prefers-reduced-motion:reduce){#rows>tr.new>td{animation:none}button.more svg{transition:none}}
`;

const page = (body: unknown, wrap = "wrap") =>
  html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width,initial-scale=1,interactive-widget=resizes-content" />
        <meta name="htmx-config" content='{"allowEval":false}' />
        <title>api-proxy admin</title>
        <style>
          ${raw(STYLE)}
        </style>
        <script src="${HTMX}" integrity="${HTMX_SRI}" crossorigin="anonymous"></script>
        <script src="/admin/app.js"></script>
      </head>
      <body>
        <div class="${wrap}">${body}</div>
        <p id="live" class="sr" aria-live="polite"></p>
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

// app.js rewrites these UTC fallbacks into local dates and "3 days ago" after every settle.
const day = (iso: string, kind: "date" | "ago") =>
  html`<time class="${kind}" datetime="${iso}">${iso.slice(0, 10)}</time>`;

const CHEVRON = raw(
  '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>',
);

const CALENDAR = raw(
  '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2.5" y="3.5" width="11" height="10" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M2.5 6.5h11M5.5 2v3M10.5 2v3" stroke="currentColor" stroke-width="1.3"/></svg>',
);

export const tokenRow = (r: TokenRow, fresh = false) => {
  const expired = !!r.expiresAt && Date.parse(r.expiresAt) <= Date.now();
  const active = r.status === "active";
  const state = expired ? "expired" : r.status;
  const classes = [active && !expired ? "" : "off", fresh ? "new" : ""].filter(Boolean).join(" ");
  return html`<tr id="tok-${r.hash}" class="${classes}" hx-target="#tok-${r.hash}" hx-swap="outerHTML">
    <td class="name">
      <div class="id">
        <span class="label" title="${r.label}">${r.label}</span><span class="last4 mono">…${r.last4}</span>
      </div>
    </td>
    <td class="prov" data-l="Providers">
      <span class="chips">${r.providers.map((p) => html`<span class="chip">${PROVIDER_UI[p].name}</span>`)}</span>
    </td>
    <td class="status"><span class="state ${state}">${state[0].toUpperCase() + state.slice(1)}</span></td>
    <td class="exp" data-l="Expires">
      <button type="button" class="when" data-iso="${r.expiresAt ?? ""}" title="Change expiry">
        ${r.expiresAt ? day(r.expiresAt, "date") : "Never"}${CALENDAR}
      </button>
      <input
        type="date"
        name="expiresAt"
        aria-label="Expiry date for ${r.label}"
        hidden
        hx-put="/admin/api/tokens/${r.hash}"
        hx-trigger="commit"
      />
    </td>
    <td class="used" data-l="Last used">${r.lastUsed ? day(r.lastUsed, "ago") : "Never"}</td>
    <td class="act">
      <button
        class="ghost"
        hx-put="/admin/api/tokens/${r.hash}"
        hx-vals='{"status":"${active ? "disabled" : "active"}"}'
        data-busy="${active ? "Disabling…" : "Enabling…"}"
      >
        ${active ? "Disable" : "Enable"}
      </button>
      <button
        class="danger"
        hx-delete="/admin/api/tokens/${r.hash}"
        hx-confirm="Delete ${r.label}?"
        data-busy="Deleting…"
      >
        Delete
      </button>
    </td>
    <td class="more">
      <button type="button" class="more" aria-expanded="false" aria-label="Details for ${r.label}">${CHEVRON}</button>
    </td>
  </tr>`;
};

export const tokenTable = (rows: TokenRow[]) =>
  html`<table>
    <thead>
      <tr>
        <th>Label</th>
        <th>Providers</th>
        <th>Status</th>
        <th>Expires</th>
        <th>Last used</th>
        <th><span class="sr">Actions</span></th>
      </tr>
    </thead>
    <tbody id="rows">
      <tr class="empty">
        <td colspan="7">No tokens yet. <span class="q">Zero minted. Zero leaked. Progress, technically.</span></td>
      </tr>
      ${rows.map((r) => tokenRow(r))}
    </tbody>
  </table>`;

// The token's Copy is the notice's main action, so it alone takes the accent.
const copyField = (value: string, what: string, main = false, shown: unknown = value) =>
  html`<div class="val${main ? " main" : ""}">
    <code class="mono">${shown}</code
    ><button type="button" class="copy${main ? "" : " ghost"}" data-copy="${value}" aria-label="Copy ${what}">
      Copy
    </button>
  </div>`;

export const createdNotice = (token: string, row: TokenRow, origin: string) => {
  const urls = row.providers.flatMap((p) => PROVIDER_UI[p].urls);
  return html`<div class="notice">
      <h3>Token created for ${row.label}</h3>
      <p>Copy it now. It won't be shown again.</p>
      ${copyField(token, "token", true)}
      <h4>${urls.length === 1 ? "Base URL" : "Base URLs"}</h4>
      ${urls.map(
        ([client, path]) =>
          html`<div class="url">
            <span>${client}</span>${copyField(
              origin + path,
              `${client} base URL`,
              false,
              // A long URL breaks before a slash in its path when it can.
              html`${origin}${path.split("/").map((part, i) => (i ? html`<wbr />/${part}` : part))}`,
            )}
          </div>`,
      )}
      <div class="done"><button type="button" class="ghost" data-done>Done</button></div>
    </div>
    <template
      ><tbody hx-swap-oob="afterbegin:#rows">
        ${tokenRow(row, true)}
      </tbody></template
    >`;
};

export const loginPage = () =>
  page(
    html`<h1>api-proxy admin</h1>
      <!-- method=post keeps the password out of the URL if htmx fails to load. -->
      <form class="card signin" method="post" hx-post="/admin/login" hx-swap="none">
        <h2>Sign in</h2>
        <label for="password">Admin password</label>
        <input type="password" id="password" name="password" autocomplete="current-password" required />
        <button type="submit">Sign in</button>
        <p id="login-error" class="err" role="alert"></p>
      </form>`,
    "wrap narrow",
  );

const addForm = (providers: Provider[]) =>
  html`<form
    id="add"
    novalidate
    method="post"
    action="/admin/api/tokens"
    hx-post="/admin/api/tokens"
    hx-target="#created"
    hx-swap="innerHTML"
  >
    <div class="fields">
      <div>
        <label for="label">Label</label>
        <input type="text" id="label" name="label" placeholder="alice-laptop" autocomplete="off" required />
      </div>
      <div>
        <label for="token">Custom token (optional)</label>
        <input
          type="text"
          id="token"
          name="token"
          placeholder="Generated if blank"
          autocomplete="off"
          spellcheck="false"
        />
      </div>
      <div>
        <label for="expires">Expires</label>
        <div class="pair">
          <select id="expires" name="expiresIn">
            <option value="">Never</option>
            <option value="7">In 7 days</option>
            <option value="30">In 30 days</option>
            <option value="90">In 90 days</option>
            <option value="date">On a date</option>
          </select>
          <input type="date" id="expiresOn" name="expiresOn" aria-label="Expiry date" />
        </div>
      </div>
    </div>
    <div class="foot">
      <fieldset class="checks">
        <legend class="sr">Providers</legend>
        ${providers.map(
          (p, i) =>
            html`<label
              ><input type="checkbox" name="providers" value="${p}" ${i === 0 ? "checked" : ""} />
              ${PROVIDER_UI[p].name}</label
            >`,
        )}
      </fieldset>
      <button type="submit" data-busy="Adding…">Add token</button>
    </div>
    <p id="add-error" class="err" role="alert"></p>
  </form>`;

export const dashboardPage = (providers: Provider[]) =>
  page(
    html`<div class="bar">
        <h1>api-proxy admin</h1>
        <a class="btn ghost" href="/admin/logout">Sign out</a>
      </div>
      <div class="card">
        <h2>Add token</h2>
        ${
          providers.length
            ? addForm(providers)
            : html`<p class="note">
                No provider has a key yet. Set one in the Worker's secrets, then reload this page.
              </p>`
        }
        <div id="created"></div>
      </div>
      <div class="card">
        <h2>Tokens</h2>
        <p id="list-error" class="err" role="alert"></p>
        <div id="tokens" hx-get="/admin/api/tokens" hx-trigger="load, poll">Loading…</div>
      </div>`,
  );
