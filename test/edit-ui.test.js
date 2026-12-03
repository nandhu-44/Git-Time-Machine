import { test } from "node:test";
import assert from "node:assert/strict";
import { disabledReason } from "../src/public/js/edit.js";

const commit = (parents) => ({ hash: "a".repeat(40), parents: Array(parents).fill("b".repeat(40)) });
const ctx = { gitVersion: "2.43.0", branches: ["main"] };

test("every edit is available for an ordinary commit on a branch", () => {
  for (const op of ["reword", "author", "squash", "drop", "revert"]) assert.equal(disabledReason(op, commit(1), ctx), "", op);
});

test("root and merge commits only allow reword and author", () => {
  for (const op of ["squash", "drop", "revert"]) {
    assert.equal(disabledReason(op, commit(0), ctx), "The first commit", op);
    assert.equal(disabledReason(op, commit(2), ctx), "Merge commit", op);
  }
  assert.equal(disabledReason("reword", commit(0), ctx), "");
  assert.equal(disabledReason("author", commit(2), ctx), "");
});

test("drop and revert need git 2.40, and nothing works off a local branch", () => {
  const old = { ...ctx, gitVersion: "2.39.5 (Apple Git-154)" };
  assert.equal(disabledReason("drop", commit(1), old), "Needs Git 2.40+");
  assert.equal(disabledReason("revert", commit(1), old), "Needs Git 2.40+");
  assert.equal(disabledReason("reword", commit(1), old), "");
  assert.equal(disabledReason("reword", commit(1), { ...ctx, branches: [] }), "Not on a local branch");
});

test("Git actions: create branch/tag always work, checkout needs a working tree, cherry-pick needs another branch", () => {
  const commit = (parents) => ({ parents: Array.from({ length: parents }, (_, i) => `p${i}`) });
  const ctx = { gitVersion: "2.43.0", branches: ["feat"], currentBranch: "main" };
  assert.equal(disabledReason("branch", commit(0), { ...ctx, branches: [] }), "", "even on a commit no local branch has");
  assert.equal(disabledReason("tag", commit(2), ctx), "");
  assert.equal(disabledReason("checkout", commit(1), ctx), "");
  assert.equal(disabledReason("checkout", commit(1), { ...ctx, bare: true }), "Bare repository");
  assert.equal(disabledReason("cherry-pick", commit(1), ctx), "");
  assert.equal(disabledReason("cherry-pick", commit(1), { ...ctx, branches: ["main"] }), "Already on main");
  assert.equal(disabledReason("cherry-pick", commit(1), { ...ctx, currentBranch: null }), "HEAD is detached");
  assert.equal(disabledReason("cherry-pick", commit(2), ctx), "Merge commit");
  assert.equal(disabledReason("cherry-pick", commit(0), ctx), "The first commit");
  assert.equal(disabledReason("cherry-pick", commit(1), { ...ctx, gitVersion: "2.39.0" }), "Needs Git 2.40+");
});
