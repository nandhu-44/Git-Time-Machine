import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { gitCommands, shellArg } from "../src/public/js/commands.js";

const require = createRequire(import.meta.url);
const { isTerminalCommand } = require("../vscode/webview-html.cjs");
const sha = "0123456789abcdef0123456789abcdef01234567";

test("commands for a commit: switch, branch, tag, and cherry-pick/revert for normal commits", () => {
  const commit = { hash: sha, parents: ["p"], refs: [{ type: "head", name: "main" }, { type: "branch", name: "feat/x" }, { type: "remote", name: "origin/main" }, { type: "tag", name: "v1" }] };
  assert.deepEqual(gitCommands(commit, { currentBranch: "main" }).map((c) => c.cmd), [
    "git switch feat/x",
    `git switch --detach ${sha}`,
    `git switch -c new-branch ${sha}`,
    `git tag new-tag ${sha}`,
    `git cherry-pick -x ${sha}`,
    `git revert ${sha}`,
  ]);
  const merge = { hash: sha, parents: ["a", "b"], refs: [] };
  assert.ok(!gitCommands(merge, { currentBranch: "main" }).some((c) => /cherry-pick|revert/.test(c.cmd)), "not for merges");
  assert.ok(!gitCommands({ hash: sha, parents: ["p"], refs: [] }, { currentBranch: null }).some((c) => /cherry-pick/.test(c.cmd)), "no branch to pick onto");
  assert.ok(!gitCommands({ hash: sha, parents: ["p"], refs: [] }, { currentBranch: "main", onCurrentBranch: true }).some((c) => /cherry-pick/.test(c.cmd)), "already on it");
});

test("branch names with shell characters are quoted for copying", () => {
  assert.equal(shellArg("feature/ok-1.2"), "feature/ok-1.2");
  assert.equal(shellArg("a;b"), "'a;b'");
  assert.equal(shellArg("it's"), "'it'\\''s'");
  assert.equal(shellArg("$(x)"), "'$(x)'");
});

test("only plain git commands can be typed into a terminal", () => {
  const ok = (cmd) => isTerminalCommand({ type: "typeInTerminal", cmd });
  assert.equal(ok(`git switch --detach ${sha}`), true);
  assert.equal(ok(`git cherry-pick -x ${sha}`), true);
  assert.equal(ok("git switch feat/x"), true);
  for (const bad of ["git switch 'a;b'", "git switch a;rm", "git switch $(id)", "git switch a|b", "rm -rf /", "git config core.pager x", "git switch", "git  switch x", `git switch ${"a".repeat(400)}`, "git switch a`b`"]) {
    assert.equal(ok(bad), false, bad);
  }
  assert.equal(isTerminalCommand({ type: "other", cmd: "git switch x" }), false);
});
