import { Hono } from "hono";
import { deleteCookie, getSignedCookie, setSignedCookie } from "hono/cookie";
import { secureHeaders } from "hono/secure-headers";
import { timingSafeEqual } from "hono/utils/buffer";

import type { Env } from "../env";
import { isProvider, PROVIDER_IDS, PROVIDERS, type Provider } from "../providers";
import { listTokens, luKey, mintToken, sha256hex, type TokenPatch } from "../tokens";
import { SCRIPT } from "./script";
import { createdNotice, dashboardPage, HTMX, loginPage, tokenRow, tokenTable } from "./views";

const COOKIE = "ap_admin";
const MAX_AGE = 86400;

const field = (fd: FormData, name: string) => {
  const v = fd.get(name);
  return typeof v === "string" ? v : "";
};

// A normalized ISO string, undefined for blank, or null when malformed or offset-less
// (an offset-less value would parse in the runtime's timezone, not the admin's).
const parseExpiry = (input: string): string | null | undefined => {
  const raw = input.trim();
  if (!raw) return undefined;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) || !/(Z|[+-]\d{2}:\d{2})$/i.test(raw) ? null : d.toISOString();
};

const app = new Hono<{ Bindings: Env }>().basePath("/admin");

app.use(
  secureHeaders({
    contentSecurityPolicy: {
      defaultSrc: ["'none'"],
      scriptSrc: ["'self'", HTMX],
      styleSrc: ["'unsafe-inline'"],
      connectSrc: ["'self'"],
      formAction: ["'self'"],
      frameAncestors: ["'none'"],
      baseUri: ["'none'"],
    },
    xFrameOptions: "DENY",
  }),
);

// Login and the static script are the only routes registered before the auth guard.
app.get("/app.js", (c) => c.body(SCRIPT, 200, { "content-type": "text/javascript; charset=utf-8" }));

app.post("/login", async (c) => {
  // The limiter fails open; the password still gates the route.
  try {
    const ip = c.req.header("cf-connecting-ip") || "unknown";
    if (!(await c.env.LOGIN_LIMITER.limit({ key: `login:${ip}` })).success)
      return c.text("Too many attempts. Wait a minute, then try again.", 429, { "retry-after": "60" });
  } catch {}
  const password = field(await c.req.formData(), "password");
  if (!c.env.ADMIN_SECRET || !(await timingSafeEqual(password, c.env.ADMIN_SECRET))) {
    console.warn("admin login failed");
    return c.text("Wrong password.", 401, { "x-field": "password" });
  }
  // The signed issue time lets the server enforce the 24-hour expiry.
  await setSignedCookie(c, COOKIE, String(Math.floor(Date.now() / 1000)), c.env.ADMIN_SECRET, {
    path: "/admin",
    httpOnly: true,
    secure: true,
    sameSite: "Strict",
    maxAge: MAX_AGE,
  });
  return c.text("ok", 200, { "HX-Redirect": "/admin" });
});

app.use("/*", async (c, next) => {
  const issued = await getSignedCookie(c, c.env.ADMIN_SECRET, COOKIE);
  if (typeof issued === "string" && Date.now() / 1000 - Number(issued) <= MAX_AGE) return next();
  return c.req.path.startsWith("/admin/api/") ? c.text("unauthorized", 401) : c.html(loginPage());
});

// Providers without a key cannot serve traffic, so the form does not offer them.
app.get("/", (c) => c.html(dashboardPage(PROVIDER_IDS.filter((p) => c.env[PROVIDERS[p].key]))));

app.get("/logout", (c) => {
  deleteCookie(c, COOKIE, { path: "/admin" });
  return c.redirect("/admin");
});

app.get("/api/tokens", async (c) => c.html(tokenTable(await listTokens(c.env.TOKENS))));

app.post("/api/tokens", async (c) => {
  // x-field names the form field at fault, so the page can mark it.
  const refuse = (at: string, text: string, status: 400 | 409 = 400) => c.text(text, status, { "x-field": at });
  const fd = await c.req.formData();
  const label = field(fd, "label").trim();
  if (!label) return refuse("label", "Add a label.");
  const providers = fd.getAll("providers").filter((p): p is Provider => typeof p === "string" && isProvider(p));
  if (!providers.length) return refuse("providers", "Pick at least one provider.");
  const custom = field(fd, "token").trim();
  if (custom && custom.length < 12) return refuse("token", "Custom tokens need 12 or more characters.");
  if (custom && (await c.env.TOKENS.get(await sha256hex(custom))))
    return refuse("token", "That token already exists. Enter another, or leave it blank to generate one.", 409);
  if (field(fd, "expiresIn") && !field(fd, "expiresAt"))
    return refuse("expiry", "Reload the page, then add the token again.");
  const expiresAt = parseExpiry(field(fd, "expiresAt"));
  if (expiresAt === null) return refuse("expiry", "That expiry date isn't valid.");

  const { token, hash, meta } = await mintToken({ label, providers, token: custom || undefined, expiresAt });
  // Creating through the writer seeds its merge base, so a first edit never depends on a KV read.
  await c.env.TOKEN_WRITER.getByName(hash).create(hash, meta);
  // KV list() can lag a minute or more, so the new row travels with the response.
  return c.html(createdNotice(token, { hash, ...meta }, new URL(c.req.url).origin));
});

app.put("/api/tokens/:hash", async (c) => {
  const hash = c.req.param("hash");
  if (!/^[0-9a-f]{64}$/.test(hash)) return c.text("That token id isn't valid.", 400);
  const fd = await c.req.formData();
  const patch: TokenPatch = {};
  if (fd.has("status")) {
    const status = field(fd, "status");
    if (status !== "active" && status !== "disabled") return c.text("That status isn't valid.", 400);
    patch.status = status;
  }
  if (fd.has("expiresAt")) {
    const expiresAt = parseExpiry(field(fd, "expiresAt"));
    if (expiresAt === null) return c.text("That expiry date isn't valid.", 400);
    patch.expiresAt = expiresAt; // undefined clears it
  }
  if (!Object.keys(patch).length) return c.text("Nothing to change.", 400);
  // lastUsed is cosmetic: read it alongside and never fail a committed patch over it.
  const [meta, lastUsed] = await Promise.all([
    c.env.TOKEN_WRITER.getByName(hash).patch(hash, patch),
    c.env.TOKENS.get(luKey(hash)).catch(() => null),
  ]);
  if (!meta) return c.text("That token no longer exists.", 404);
  return c.html(tokenRow({ hash, ...meta, lastUsed: lastUsed ?? undefined }));
});

app.delete("/api/tokens/:hash", async (c) => {
  const hash = c.req.param("hash");
  if (!/^[0-9a-f]{64}$/.test(hash)) return c.text("That token id isn't valid.", 400);
  await c.env.TOKEN_WRITER.getByName(hash).remove(hash);
  return c.body(null);
});

export default app;
