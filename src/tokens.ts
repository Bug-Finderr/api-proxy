// Tokens are stored under SHA-256(token); the plaintext is never persisted.
import { DurableObject } from "cloudflare:workers";

import type { Env } from "./env";
import type { Provider } from "./providers";

export interface TokenMetadata {
  label: string;
  last4: string;
  providers: Provider[];
  status: "active" | "disabled";
  createdAt: string;
  expiresAt?: string;
}

export type TokenRow = TokenMetadata & { hash: string; lastUsed?: string };
export type TokenPatch = Partial<Pick<TokenMetadata, "status" | "expiresAt">>;

export async function sha256hex(input: string): Promise<string> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input))).toHex();
}

export const generateToken = () =>
  `ptk_${crypto.getRandomValues(new Uint8Array(24)).toBase64({ alphabet: "base64url", omitPadding: true })}`;

export async function mintToken(input: { label: string; providers: Provider[]; token?: string; expiresAt?: string }) {
  const token = input.token || generateToken();
  const meta: TokenMetadata = {
    label: input.label,
    last4: token.slice(-4),
    providers: input.providers,
    status: "active",
    createdAt: new Date().toISOString(),
    expiresAt: input.expiresAt,
  };
  return { token, hash: await sha256hex(token), meta };
}

// A separate key, so stamping activity can never rewrite (or revive) a token record.
export const luKey = (hash: string) => `${hash}:lu`;

/** Active metadata, "expired", or null for unknown, disabled and malformed records. */
export async function readToken(kv: KVNamespace, hash: string): Promise<TokenMetadata | "expired" | null> {
  const meta = await kv.get<TokenMetadata>(hash, "json");
  if (meta?.status !== "active") return null;
  if (!meta.expiresAt) return meta;
  const expires = Date.parse(meta.expiresAt);
  if (Number.isNaN(expires)) return null;
  return expires <= Date.now() ? "expired" : meta;
}

export async function listTokens(kv: KVNamespace): Promise<TokenRow[]> {
  const hashes = (await kv.list()).keys.map((k) => k.name).filter((name) => !name.endsWith(":lu"));
  const values = new Map<string, string | null>();
  // A bulk get takes at most 100 keys: 50 records plus their usage stamps.
  for (let i = 0; i < hashes.length; i += 50) {
    const batch = await kv.get(hashes.slice(i, i + 50).flatMap((h) => [h, luKey(h)]));
    for (const [key, value] of batch) values.set(key, value);
  }
  return hashes.flatMap((hash) => {
    const raw = values.get(hash);
    if (!raw) return [];
    const meta: TokenMetadata = JSON.parse(raw);
    return [{ hash, ...meta, lastUsed: values.get(luKey(hash)) ?? undefined }];
  });
}

// The first use per UTC day per isolate is stamped, keeping KV writes inside the free quota.
const stampedDay = new Map<string, string>();

export async function touchLastUsed(kv: KVNamespace, hash: string): Promise<void> {
  const now = new Date().toISOString();
  const day = now.slice(0, 10);
  if (stampedDay.get(hash) === day) return;
  stampedDay.set(hash, day); // claim before the await so concurrent requests dedupe
  try {
    await kv.put(luKey(hash), now);
  } catch (err) {
    stampedDay.delete(hash); // a later request retries today
    console.warn("lastUsed stamp failed", err);
  }
}

// KV refuses a second write to one key within a second (429), as two quick edits to a token do;
// Cloudflare's advice is to retry with backoff.
export async function kvWrite(write: () => Promise<void>): Promise<void> {
  for (let wait = 1000; ; wait *= 2) {
    try {
      return await write();
    } catch (err) {
      if (wait > 4000 || !String(err).includes("429")) throw err;
      await scheduler.wait(wait);
    }
  }
}

// KV has no atomic read-modify-write and no read-your-write guarantee, so admin mutations are
// serialized through one DO per hash whose own storage is the merge base. KV is written through
// for the proxy's reads and never merged from once this DO has state (a stale KV echo once
// revived a disabled token).
export class TokenWriter extends DurableObject<Env> {
  private queue: Promise<unknown> = Promise.resolve();

  private run<T>(job: () => Promise<T>): Promise<T> {
    const next = this.queue.then(job, job);
    this.queue = next.catch(() => {});
    return next;
  }

  create(hash: string, meta: TokenMetadata): Promise<void> {
    return this.run(async () => {
      await this.ctx.storage.delete("deleted");
      await this.ctx.storage.put("meta", meta);
      await kvWrite(() => this.env.TOKENS.put(hash, JSON.stringify(meta)));
    });
  }

  patch(hash: string, patch: TokenPatch): Promise<TokenMetadata | null> {
    return this.run(async () => {
      // Tokens older than the writer bootstrap from KV, unless a tombstone marks KV as a stale echo.
      const base =
        (await this.ctx.storage.get<TokenMetadata>("meta")) ??
        ((await this.ctx.storage.get("deleted")) ? null : await this.env.TOKENS.get<TokenMetadata>(hash, "json"));
      if (!base) return null;
      // `expiresAt: undefined` clears the expiry: JSON.stringify drops the key.
      const updated = { ...base, ...patch };
      await this.ctx.storage.put("meta", updated);
      try {
        await kvWrite(() => this.env.TOKENS.put(hash, JSON.stringify(updated)));
      } catch (err) {
        // Keep the merge base honest: a failed KV write must not replay later.
        await this.ctx.storage.put("meta", base);
        throw err;
      }
      return updated;
    });
  }

  remove(hash: string): Promise<void> {
    return this.run(async () => {
      // KV first: if it throws, nothing is tombstoned and a retry starts clean.
      // In turn, so a failed stamp delete can't leave a retrying token delete running after the job ends.
      await kvWrite(() => this.env.TOKENS.delete(hash));
      await kvWrite(() => this.env.TOKENS.delete(luKey(hash)));
      await this.ctx.storage.delete("meta");
      await this.ctx.storage.put("deleted", true);
    });
  }
}
