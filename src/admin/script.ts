// Dashboard behaviour, served from /admin/app.js so the CSP needs no 'unsafe-eval' for hx-on handlers.
export const SCRIPT = `
const $ = (selector) => document.querySelector(selector);
const flash = (text) => { const f = $("#flash"); if (f) f.textContent = text; };
const localInput = (iso) => {
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};

document.addEventListener("htmx:responseError", (e) => {
  const x = e.detail.xhr;
  if ($("#login-error")) $("#login-error").textContent = x.responseText || "login failed";
  else if (x.status === 401) location.href = "/admin";
  else flash(x.responseText || "request failed (" + x.status + ")");
});
document.addEventListener("htmx:sendError", () => flash("network error - proxy unreachable"));
document.addEventListener("htmx:afterRequest", (e) => {
  if (!e.detail.successful) return;
  if (e.detail.requestConfig.verb !== "get") flash("");
  if (e.detail.elt.matches("form#add")) e.detail.elt.reset();
});
document.addEventListener("htmx:afterSettle", () => {
  for (const t of document.querySelectorAll("time[datetime]"))
    t.textContent = new Date(t.dateTime).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
});
// Datetime inputs hold local time; the server stores UTC.
document.addEventListener("htmx:configRequest", (e) => {
  const p = e.detail.parameters;
  if (p.expiresAt) p.expiresAt = new Date(p.expiresAt).toISOString();
});

document.addEventListener("click", (e) => {
  const code = e.target.closest("code.copy");
  if (code)
    navigator.clipboard.writeText(code.textContent).then(() => {
      code.classList.add("copied");
      setTimeout(() => code.classList.remove("copied"), 1000);
    });
  const open = $("#rows .editing");
  if (open && !open.parentElement.contains(e.target)) open.dispatchEvent(new Event("focusout", { bubbles: true }));
  const edit = e.target.closest("button.edit");
  if (!edit) return;
  htmx.trigger("#tokens", "htmx:abort"); // an in-flight poll must not swap the row away mid-edit
  const input = edit.nextElementSibling;
  edit.style.display = "none";
  input.style.display = "";
  input.classList.add("editing");
  input.value = input.dataset.prefill = edit.dataset.iso ? localInput(edit.dataset.iso) : "";
  input.focus();
  input.offsetWidth; // lay the input out so the picker anchors to it
  try { input.showPicker(); } catch {}
});

// The picker's Today button fills the current time; snap it to end of day and keep the picker open.
document.addEventListener("input", (e) => {
  const t = e.target;
  if (t.type !== "datetime-local" || t.value.slice(11) !== new Date().toTimeString().slice(0, 5)) return;
  t.value = t.value.slice(0, 11) + "23:59";
  t.dataset.snap = "1";
  t.blur();
  try { t.showPicker(); } catch {}
});

document.addEventListener("focusout", (e) => {
  const t = e.target;
  if (!t.matches("#rows input[type=datetime-local]")) return;
  if (t.dataset.snap) {
    delete t.dataset.snap;
    return;
  }
  if (t.value !== t.dataset.prefill) htmx.trigger(t, "commit");
  t.classList.remove("editing");
  t.style.display = "none";
  t.previousElementSibling.style.display = "";
});

setInterval(() => {
  if (document.visibilityState === "visible" && !$(".editing") && $("#tokens")) htmx.trigger("#tokens", "poll");
}, 120000);
`;
