import admin from "./admin";
import type { Env } from "./env";
import { handleProxy } from "./proxy";
import { handleWsProxy } from "./ws";

export { UsEgress } from "./providers";
export { TokenWriter } from "./tokens";

export default {
  fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> | Response {
    if (req.headers.get("upgrade")?.toLowerCase() === "websocket") return handleWsProxy(req, env, ctx);
    const { pathname } = new URL(req.url);
    if (pathname === "/admin" || pathname.startsWith("/admin/")) return admin.fetch(req, env, ctx);
    return handleProxy(req, env, ctx);
  },
} satisfies ExportedHandler<Env>;
