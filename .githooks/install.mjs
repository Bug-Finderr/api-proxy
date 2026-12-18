import { existsSync, lstatSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { $ } from "bun";

// Changing core.hooksPath would disable every other hook in the checkout.
if (!existsSync(".git") || (await $`git config --get core.hooksPath`.quiet().nothrow()).exitCode !== 1) process.exit(0);

const hook = (await $`git rev-parse --git-path hooks/pre-commit`.quiet()).text().trim();
const existing = lstatSync(hook, { throwIfNoEntry: false });
if (existing) {
  if (!existing.isFile()) process.exit(0);
  const script = readFileSync(hook, "utf8").trimEnd();
  if (!script.includes("call_lefthook()") || !script.endsWith('call_lefthook run "pre-commit" "$@"')) process.exit(0);
  unlinkSync(hook);
}
mkdirSync(dirname(hook), { recursive: true });
writeFileSync(hook, '#!/bin/sh\nif test -x .githooks/pre-commit; then exec .githooks/pre-commit "$@"; fi\n', {
  flag: "wx",
  mode: 0o755,
});
