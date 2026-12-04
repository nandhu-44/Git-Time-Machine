import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { git } from "../src/git.js";
import { makeFixture } from "./fixture.js";

const require = createRequire(import.meta.url);
const { inlineBlameHoverMarkdown, HOVER_COMMANDS, escapeMarkdown, isCommitId, parsePorcelainBlameLine, resolveRepoFileReal } = require("../vscode/webview-html.cjs");

test("the blame hover can't be given extra links by a crafted author or subject", () => {
  const md = inlineBlameHoverMarkdown(
    { hash: "a".repeat(40), author: "x](command:workbench.action.terminal.sendSequence?%7B%7D) [y", summary: "[click](command:evil) <img src=x>", time: 1 },
    { root: "/repo", fileUri: { path: "/repo/f.js" }, dateText: "1/1/2026", line: 12 },
  );
  const links = [...md.matchAll(/(?<!\\)\[[^\]]*(?<!\\)\]\((command:[^?)]+)\?([^)]*)\)/g)];
  assert.deepEqual(links.map((m) => m[1]), ["command:gitTm.openCommit", "command:gitTm.openFileHistory", "command:gitTm.openLineHistory"], md);
  assert.deepEqual(JSON.parse(decodeURIComponent(links[2][2])), [{ path: "/repo/f.js" }, 12], "Line History gets the file and the hovered line");
  assert.ok(md.includes("\\[click\\]\\(command:evil\\)"), "subject shown literally");
  assert.ok(md.includes("\\<img") && !/(^|[^\\])<img/.test(md), "angle brackets are escaped, so no raw HTML");
  assert.deepEqual(HOVER_COMMANDS, ["gitTm.openCommit", "gitTm.openFileHistory", "gitTm.openLineHistory"]);
  const noLine = inlineBlameHoverMarkdown({ hash: "a".repeat(40), author: "Ada", time: 1 }, { root: "/repo", fileUri: {} });
  assert.ok(!noLine.includes("openLineHistory"), "no Line History link without a line");
  assert.equal(inlineBlameHoverMarkdown({ uncommitted: true, hash: "0".repeat(40) }, { root: "/r", fileUri: {} }), "**Uncommitted changes**");
  assert.equal(escapeMarkdown("a\nb"), "a b", "no line breaks to start new markdown blocks");
});

test("commit ids: SHA-1 and SHA-256, full or abbreviated", () => {
  assert.equal(isCommitId("abc1234"), true);
  assert.equal(isCommitId("a".repeat(40)), true);
  assert.equal(isCommitId("b".repeat(64)), true);
  assert.equal(isCommitId("abc12"), false);
  assert.equal(isCommitId("c".repeat(65)), false);
  assert.equal(isCommitId("HEAD~1"), false);
  const sha256 = "d".repeat(64);
  assert.equal(parsePorcelainBlameLine(`${sha256} 3 3 1\nauthor Ada\nauthor-time 1700000000\nsummary Hi\n\tline\n`)?.hash, sha256);
});

test("blaming the editor's text (--contents -) marks unsaved lines as uncommitted", async () => {
  const fx = makeFixture();
  try {
    const file = "notes.txt";
    writeFileSync(path.join(fx.repo, file), "one\ntwo\nthree\n");
    fx.git("add", file);
    fx.git("commit", "-q", "-m", "notes");
    const saved = await git(fx.repo, ["blame", "-L", "2,2", "--porcelain", "--contents", "-", "--", file], { input: "one\ntwo\nthree\n" });
    assert.equal(parsePorcelainBlameLine(saved).uncommitted, false);
    assert.equal(parsePorcelainBlameLine(saved).summary, "notes");
    // An unsaved line inserted above: line 2 is now the new text, not "two".
    const edited = await git(fx.repo, ["blame", "-L", "2,2", "--porcelain", "--contents", "-", "--", file], { input: "one\nNEW\ntwo\nthree\n" });
    assert.equal(parsePorcelainBlameLine(edited).uncommitted, true);
    assert.equal(readFileSync(path.join(fx.repo, file), "utf8"), "one\ntwo\nthree\n", "the file on disk is untouched");
  } finally {
    rmSync(fx.dir, { recursive: true, force: true });
  }
});

test("Open in Editor refuses symlinks that lead out of the repository", (t) => {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), "git-tm-open-")));
  try {
    const root = path.join(dir, "repo");
    mkdirSync(path.join(root, "src"), { recursive: true });
    writeFileSync(path.join(root, "src", "a.js"), "x");
    writeFileSync(path.join(dir, "secret.txt"), "s");
    try {
      symlinkSync(path.join(dir, "secret.txt"), path.join(root, "link.txt"));
      symlinkSync(path.join(root, "src", "a.js"), path.join(root, "inside.js"));
    } catch {
      t.skip("symlinks not available");
      return;
    }
    assert.equal(resolveRepoFileReal(root, "src/a.js"), path.join(root, "src", "a.js"));
    assert.equal(resolveRepoFileReal(root, "inside.js"), path.join(root, "src", "a.js"), "links within the repository are fine");
    assert.equal(resolveRepoFileReal(root, "link.txt"), null);
    assert.equal(resolveRepoFileReal(root, "../secret.txt"), null);
    assert.equal(resolveRepoFileReal(root, "missing.js"), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("inline blame is off by default", () => {
  const manifest = JSON.parse(readFileSync(new URL("../vscode/package.json", import.meta.url), "utf8"));
  assert.equal(manifest.contributes.configuration.properties["gitTm.inlineBlame"].default, false);
});

test("file paths are matched to the repository by real path (symlinks, Windows drive case)", (t) => {
  const { repoRelativePath } = require("../vscode/webview-html.cjs");
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), "git-tm-rel-")));
  try {
    const root = path.join(dir, "repo");
    mkdirSync(path.join(root, "src"), { recursive: true });
    writeFileSync(path.join(root, "src", "a.js"), "x");
    assert.equal(repoRelativePath(root, path.join(root, "src", "a.js")), "src/a.js");
    assert.equal(repoRelativePath(root, root), null);
    assert.equal(repoRelativePath(root, path.join(dir, "elsewhere.js")), null);
    try {
      symlinkSync(root, path.join(dir, "link"), "junction");
    } catch {
      t.diagnostic("symlinks not available; skipped the link case");
      return;
    }
    // The workspace was opened through a link; git reports the real root.
    assert.equal(repoRelativePath(root, path.join(dir, "link", "src", "a.js")), "src/a.js");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  // Windows compares drive letters and paths case-insensitively (VS Code says c:\\, git says C:/).
  assert.equal(repoRelativePath("C:\\\\work\\\\repo", "c:\\\\work\\\\repo\\\\src\\\\a.js", path.win32), "src/a.js");
});
