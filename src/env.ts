import type { TokenWriter } from "./tokens";

export interface Env {
  TOKENS: KVNamespace;
  US_EGRESS: DurableObjectNamespace;
  TOKEN_WRITER: DurableObjectNamespace<TokenWriter>;
  RATE_LIMITER: RateLimit;
  LOGIN_LIMITER: RateLimit;
  ADMIN_SECRET: string;
  // A provider without its key answers 501.
  OPENAI_API_KEY?: string;
  ANTHROPIC_API_KEY?: string;
  GEMINI_API_KEY?: string;
  OPENROUTER_API_KEY?: string;
  // Test-only origin overrides.
  OPENAI_UPSTREAM?: string;
  ANTHROPIC_UPSTREAM?: string;
  GEMINI_UPSTREAM?: string;
  OPENROUTER_UPSTREAM?: string;
}
