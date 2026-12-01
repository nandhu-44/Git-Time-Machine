import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { canonicalPath, samePath } from "../src/paths.js";

test("samePath ignores case only on Windows", () => {
  assert.equal(samePath("C:\\Repo\\x", "c:\\repo\\X", "win32"), true);
  assert.equal(samePath("C:/Repo/x", "c:\\repo\\x", "win32"), true, "slashes are normalized on Windows");
  assert.equal(samePath("/a/Repo", "/a/repo", "linux"), false);
  assert.equal(samePath("/a/Repo", "/a/Repo", "darwin"), true);
});

test("canonicalPath resolves symlinks and falls back for missing paths", async (t) => {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), "git-tm-paths-")));
  try {
    const real = path.join(dir, "real");
    mkdirSync(real);
    const link = path.join(dir, "link");
    try {
      symlinkSync(real, link, "dir");
    } catch {
      return t.skip("symlinks are not available here");
    }
    assert.equal(await canonicalPath(link), realpathSync.native(real));
    const missing = path.join(dir, "nope", "..", "gone");
    assert.equal(await canonicalPath(missing), path.resolve(missing));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
