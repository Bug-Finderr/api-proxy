import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

import { FAKE } from "./test/fakes.ts";

export default defineConfig({
  test: {
    restoreMocks: true,
    projects: [
      {
        // Proxy logic inside workerd, with wrangler.toml's bindings, fake keys and a mocked fetch.
        plugins: [cloudflareTest({ wrangler: { configPath: "./wrangler.toml" }, miniflare: { bindings: FAKE } })],
        test: { name: "worker", include: ["test/*.test.ts"] },
      },
      {
        // Real client libraries against a local Worker in front of a mock upstream.
        test: { name: "sdk-compat", include: ["test/sdk-compat/*.test.ts"], testTimeout: 60_000, hookTimeout: 60_000 },
      },
    ],
  },
});
