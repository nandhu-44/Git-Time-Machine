import { test } from "node:test";
import assert from "node:assert/strict";
import { stashLabel } from "../src/public/js/ui.js";
import { worktreeSummary } from "../src/public/js/history.js";

test("stash labels read like people wrote them", () => {
  assert.deepEqual(stashLabel("WIP on main: 1a2b3c4 Fix the parser"), { branch: "main", text: "Fix the parser", wip: true });
  assert.deepEqual(stashLabel("On feature/x: try a smaller cache"), { branch: "feature/x", text: "try a smaller cache", wip: false });
  assert.deepEqual(stashLabel("odd message"), { branch: "", text: "odd message", wip: false });
  assert.equal(stashLabel("").text, "(no message)");
});

test("the uncommitted-changes row says what's staged, like git status", () => {
  assert.equal(worktreeSummary({ changes: 3, staged: 1, unstaged: 1, untracked: 1 }), "1 staged · 2 not staged");
  assert.equal(worktreeSummary({ changes: 2, staged: 2, unstaged: 0, untracked: 0 }), "2 staged");
  assert.equal(worktreeSummary({ changes: 1, staged: 0, unstaged: 0, untracked: 1 }), "1 not staged");
  assert.equal(worktreeSummary({ changes: 4 }), "4 files", "older servers without the counts");
});
