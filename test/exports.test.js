import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";

// Imports by package name resolve through package.json "exports".
import * as api from "git-tm";
import * as git from "git-tm/git";
import * as server from "git-tm/server";
import * as graph from "git-tm/graph";
import * as edit from "git-tm/edit";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

test("the main entry exposes the public API", () => {
  for (const name of ["openRepo", "git", "GitError", "webUrl", "createServer", "listen", "createLayout", "layout", "planEdit", "applyEdit", "listBackups", "undoEdit"]) {
    assert.equal(typeof api[name], "function", name);
  }
  assert.equal(api.WORKTREE, "WORKTREE");
  assert.equal(api.INDEX, "INDEX");
  assert.equal(api.openRepo, git.openRepo);
  assert.equal(api.checkRev, git.checkRev, "declared by src/types/index.d.ts (export * from git), so exported too");
  assert.equal(api.createServer, server.createServer);
  assert.equal(api.createApiHandler, server.createApiHandler);
  assert.equal(typeof api.createApiHandler, "function");
  assert.equal(api.layout, graph.layout);
  assert.equal(api.planEdit, edit.planEdit);
});

test("every export has a type declaration file", () => {
  for (const [sub, target] of Object.entries(pkg.exports)) {
    if (typeof target === "string") continue;
    assert.ok(existsSync(new URL("../" + target.types, import.meta.url)), `${sub} types`);
    assert.ok(existsSync(new URL("../" + target.default, import.meta.url)), `${sub} code`);
    assert.ok(target.default.startsWith("./src/") && target.types.startsWith("./src/"), `${sub} is published`);
  }
});
