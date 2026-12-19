import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { $ } from "bun";

// Changing core.hooksPath would disable every other hook in the checkout.
if (!existsSync(".git") || (await $`git config --get core.hooksPath`.quiet().nothrow()).exitCode !== 1) process.exit(0);

const hook = (await $`git rev-parse --git-path hooks/pre-commit`.quiet()).text().trim();
const run = 'if test -x .githooks/pre-commit; then exec .githooks/pre-commit "$@"; fi\n';
const existing = lstatSync(hook, { throwIfNoEntry: false });
if (!existing) {
  mkdirSync(dirname(hook), { recursive: true });
  writeFileSync(hook, "#!/bin/sh\n" + run, { flag: "wx", mode: 0o755 });
} else if (existing.isFile()) {
  // Earlier local checks still run, and older worktrees still need Lefthook.
  const script = readFileSync(hook, "utf8");
  const old = '\ncall_lefthook run "pre-commit" "$@"';
  if (script.includes("call_lefthook()") && script.trimEnd().endsWith(old) && !script.includes(run)) {
    const at = script.lastIndexOf(old) + 1;
    writeFileSync(hook, script.slice(0, at) + run + script.slice(at));
  }
}
