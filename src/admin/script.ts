// Dashboard behaviour, served from /admin/app.js so the CSP needs no 'unsafe-eval' for hx-on handlers.
export const SCRIPT = `
const $ = (selector) => document.querySelector(selector);
const live = (text) => { if ($("#live")) $("#live").textContent = text; };
const pad = (n) => String(n).padStart(2, "0");
const inDays = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return d; };
const ymd = (d) => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
// An expiry date ends at 23:59 local time; the server stores UTC.
const endOfDay = (date) => {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(y, m - 1, d, 23, 59).toISOString();
};
// lastUsed is stamped at most once a day, so it reads in whole days.
const dayNumber = (d) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 864e5;
const relative = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
const ago = (d) => {
  const days = Math.max(0, dayNumber(new Date()) - dayNumber(d));
  const text = days < 30 ? relative.format(-days, "day")
    : days < 365 ? relative.format(-Math.floor(days / 30), "month")
    : relative.format(-Math.floor(days / 365), "year");
  return text[0].toUpperCase() + text.slice(1);
};

const busyButton = (elt) => (elt.matches("form") ? elt.querySelector("[data-busy]") : elt.matches("[data-busy]") ? elt : null);
const rowOf = (elt) => elt.closest("#rows > tr[id]");
const clearStrip = (row) => { if (row.nextElementSibling?.matches("tr.strip")) row.nextElementSibling.remove(); };
// A strip under a row holds its delete confirmation or its error.
const strip = (row, kind, text, actions = []) => {
  clearStrip(row);
  const tr = document.createElement("tr");
  const box = document.createElement("div");
  const message = document.createElement("span");
  const buttons = document.createElement("span");
  tr.className = "strip " + kind;
  box.className = "strip-in";
  message.textContent = text;
  if (kind === "error") message.setAttribute("role", "alert");
  for (const [label, style, run] of actions) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = style;
    b.textContent = label;
    b.addEventListener("click", () => { tr.remove(); run(); });
    buttons.append(b);
  }
  box.append(message, buttons);
  const cell = tr.insertCell();
  cell.colSpan = 7;
  cell.append(box);
  row.after(tr);
  return tr;
};
const FIELDS = { label: "#label", token: "#token", providers: ".checks", expiry: "#expiresOn" };
// Errors land next to their cause: the failed row, the add form, sign-in or the token list.
const showError = (elt, text, field) => {
  const row = rowOf(elt);
  if (row) return void strip(row, "error", text);
  const form = elt.closest("#add");
  if (form) {
    $("#add-error").textContent = text;
    const at = FIELDS[field] && form.querySelector(FIELDS[field]);
    if (at) {
      at.setAttribute("aria-invalid", "true");
      if (at.matches("input")) at.focus();
    }
    return;
  }
  if ($("#login-error")) {
    $("#login-error").textContent = text;
    if (field === "password") $("#password").setAttribute("aria-invalid", "true");
  } else if ($("#list-error")) $("#list-error").textContent = text;
};

// Bookkeeping follows each XHR rather than htmx events: a row's reply replaces the row, and events
// from replaced elements never reach the document.
let listXhr = null;
const abortList = () => { if (listXhr) htmx.trigger("#tokens", "htmx:abort"); };
// One edit per row at a time; later ones wait here and go out by row id once the row's reply lands.
const waiting = new Map();
const send = (id, [verb, path, values]) => {
  const row = document.getElementById(id);
  if (row) htmx.ajax(verb, path, { source: row, target: row, swap: "outerHTML", values });
};
// KV list() can lag a minute behind an add, so a new row is put back after list refreshes for a while.
const fresh = new Map();

// A row edit cancels an in-flight list refresh first, so the refresh can't replace the row under it.
// A double-click's second click is dropped: after a fast reply it would land on Enable and undo the Disable.
document.addEventListener("click", (e) => {
  if (!e.target.closest("#rows [hx-put], #rows [hx-delete]")) return;
  if (e.detail > 1) return void e.stopPropagation();
  abortList();
}, true);
document.addEventListener("htmx:confirm", (e) => {
  const elt = e.detail.elt;
  // A button whose request is still pending ignores further clicks.
  if (elt.dataset.idle) return void e.preventDefault();
  const row = rowOf(elt);
  // send() issues from the row itself, so its queued edit goes straight out.
  if (row && row !== elt && waiting.has(row.id) && !e.detail.question) {
    e.preventDefault();
    const values = elt.matches("input") ? { expiresAt: elt.value } : JSON.parse(elt.getAttribute("hx-vals") || "{}");
    waiting.get(row.id).push([e.detail.verb, e.detail.path, values]);
    const button = busyButton(elt);
    if (button) {
      button.dataset.idle = button.textContent;
      button.textContent = button.dataset.busy;
    }
    return;
  }
  if (!e.detail.question) return;
  e.preventDefault();
  abortList();
  const id = row.id;
  const request = ["delete", e.detail.path, {}];
  const tr = strip(row, "confirm", e.detail.question + " This can't be undone.", [
    ["Keep", "ghost", () => document.getElementById(id)?.querySelector(".danger")?.focus()],
    ["Delete", "danger", () => {
      if (waiting.has(id)) waiting.get(id).push(request);
      else if (elt.isConnected) e.detail.issueRequest(true);
      else send(id, request);
    }],
  ]);
  tr.querySelector("button").focus();
});

// Date fields hold local dates; the server stores UTC.
document.addEventListener("htmx:configRequest", (e) => {
  const p = e.detail.parameters;
  if (p.expiresIn !== undefined) {
    const preset = p.expiresIn;
    if (preset === "date" && !p.expiresOn) {
      e.preventDefault();
      return showError(e.detail.elt, "Pick an expiry date.", "expiry");
    }
    p.expiresAt = preset === "date" ? endOfDay(p.expiresOn)
      : preset ? endOfDay(ymd(inDays(Number(preset)))) : "";
    delete p.expiresIn;
    delete p.expiresOn;
  } else if (/^\\d{4}-\\d{2}-\\d{2}$/.test(p.expiresAt ?? "")) p.expiresAt = endOfDay(p.expiresAt);
});

document.addEventListener("htmx:beforeRequest", (e) => {
  const { elt, xhr, requestConfig } = e.detail;
  const button = busyButton(elt);
  if (button) {
    button.dataset.idle = button.textContent;
    button.textContent = button.dataset.busy;
  }
  const row = rowOf(elt);
  if (row) {
    const id = row.id;
    clearStrip(row);
    if (!waiting.has(id)) waiting.set(id, []);
    xhr.addEventListener("loadend", () => {
      const ok = xhr.status === 200;
      if (ok && requestConfig.verb === "delete") fresh.delete(id);
      // A failed edit drops the queue so its error stays in view; a deleted row has nothing left to edit.
      const next = ok && waiting.get(id)?.shift();
      if (next && document.getElementById(id)) return send(id, next);
      waiting.delete(id);
      for (const b of document.getElementById(id)?.querySelectorAll("[data-idle]") ?? []) {
        b.textContent = b.dataset.idle;
        delete b.dataset.idle;
      }
    });
  }
  if (elt.matches("#tokens")) {
    listXhr = xhr;
    xhr.addEventListener("loadend", () => { if (listXhr === xhr) listXhr = null; });
  }
  if (elt.matches("#add")) {
    $("#add-error").textContent = "";
    for (const field of elt.querySelectorAll("[aria-invalid]")) field.removeAttribute("aria-invalid");
  }
});
document.addEventListener("htmx:beforeSwap", (e) => {
  if (e.detail.target.id !== "created" || e.detail.xhr.status !== 200) return;
  const doc = new DOMParser().parseFromString(e.detail.serverResponse, "text/html");
  const tr = doc.querySelector("template")?.content.querySelector("tr[id]");
  if (!tr) return;
  // A refresh may have shown the new token already; drop that copy so the row isn't doubled.
  const shown = document.getElementById(tr.id);
  if (shown) {
    clearStrip(shown);
    shown.remove();
  }
  tr.classList.remove("new");
  fresh.set(tr.id, { html: tr.outerHTML, at: Date.now() });
});
document.addEventListener("htmx:afterRequest", (e) => {
  const elt = e.detail.elt;
  const button = busyButton(elt);
  if (button?.dataset.idle) {
    button.textContent = button.dataset.idle;
    delete button.dataset.idle;
  }
  if (!e.detail.successful) return;
  if (elt.matches("#add")) {
    elt.reset();
    $("#expiresOn").disabled = true;
  }
  if (elt.matches("#tokens") && $("#list-error")) $("#list-error").textContent = "";
});
document.addEventListener("htmx:responseError", (e) => {
  const x = e.detail.xhr;
  if (x.status === 401 && !$("#login-error")) return void (location.href = "/admin");
  showError(e.detail.elt, x.responseText || "Something went wrong (" + x.status + ").", x.getResponseHeader("x-field"));
});
document.addEventListener("htmx:sendError", (e) =>
  showError(e.detail.elt, "Couldn't reach the proxy. Check your connection and try again."));

const opened = new Set();
const setOpen = (row, on) => {
  row.classList.toggle("open", on);
  row.querySelector("button.more").setAttribute("aria-expanded", String(on));
  if (on) opened.add(row.id);
  else opened.delete(row.id);
};
document.addEventListener("htmx:afterSettle", (e) => {
  const rows = $("#rows");
  if (rows)
    for (const [id, f] of fresh) {
      const row = document.getElementById(id);
      if (Date.now() - f.at > 90000) fresh.delete(id);
      else if (!row) {
        rows.insertAdjacentHTML("afterbegin", f.html);
        htmx.process(rows.firstElementChild);
      } else if (e.target === row) f.html = row.outerHTML; // only the server's copy, never an open editor
    }
  for (const t of document.querySelectorAll("time.date"))
    t.textContent = new Date(t.dateTime).toLocaleDateString(undefined, { dateStyle: "medium" });
  for (const t of document.querySelectorAll("time.ago")) {
    const d = new Date(t.dateTime);
    t.textContent = ago(d);
    t.title = d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  }
  for (const id of opened) if (document.getElementById(id)) setOpen(document.getElementById(id), true);
});

const say = (button, text) => {
  button.textContent = text;
  button.classList.toggle("copied", text === "Copied");
  live(text);
  clearTimeout(button.timer);
  button.timer = setTimeout(() => {
    button.textContent = "Copy";
    button.classList.remove("copied");
  }, 2000);
};
document.addEventListener("click", (e) => {
  const copy = e.target.closest("button.copy");
  if (copy) navigator.clipboard.writeText(copy.dataset.copy).then(() => say(copy, "Copied"), () => say(copy, "Copy failed"));
  if (e.target.closest("[data-done]")) $("#created").replaceChildren();
  // On narrow screens each row is one line that opens in place.
  const toggle = e.target.closest("button.more, #rows td.name");
  const row = toggle && toggle.closest("tr");
  if (row && getComputedStyle(row.querySelector("td.more")).display !== "none") setOpen(row, !row.classList.contains("open"));
  const when = e.target.closest("button.when");
  // The row's pending reply would replace an editor opened now, losing the date.
  if (!when || waiting.has(rowOf(when).id)) return;
  abortList(); // an in-flight refresh must not swap the row away mid-edit
  const input = when.nextElementSibling;
  when.hidden = true;
  input.hidden = false;
  input.classList.add("editing");
  input.value = input.dataset.prefill = when.dataset.iso ? ymd(new Date(when.dataset.iso)) : "";
  input.focus();
  input.offsetWidth; // lay the input out so the picker anchors to it
  try { input.showPicker(); } catch {}
});
// An expiry edit saves when the field loses focus, and only a complete, changed date.
document.addEventListener("focusout", (e) => {
  const t = e.target;
  if (!t.matches("#rows input.editing")) return;
  if (t.validity.badInput) strip(rowOf(t), "error", "Expiry unchanged: finish the date, or clear it to remove the expiry.");
  else if (t.value !== t.dataset.prefill) {
    abortList();
    htmx.trigger(t, "commit");
  }
  t.classList.remove("editing");
  t.hidden = true;
  t.previousElementSibling.hidden = false;
});
document.addEventListener("change", (e) => {
  if (e.target.id === "expires") $("#expiresOn").disabled = e.target.value !== "date";
});
document.addEventListener("input", (e) => {
  const field = e.target.closest("[aria-invalid]");
  if (field) field.removeAttribute("aria-invalid");
});

setInterval(() => {
  if (document.visibilityState === "visible" && !waiting.size && !$(".editing, tr.confirm") && $("#tokens"))
    htmx.trigger("#tokens", "poll");
}, 120000);
`;
