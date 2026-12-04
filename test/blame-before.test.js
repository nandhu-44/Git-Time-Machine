// Blame's "before this change": what Repo.blame reports for it (each line's number in its commit, the
// commit's file name and the parent it came from), and lineBefore(), which finds the line in the parent.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { openRepo } from "../src/git.js";
import { lineBefore } from "../src/public/js/patch.js";
import { fileLinesHash } from "../src/public/js/lines.js";

let dir;
let repo;
const c = {}; // commit ids

before(async () => {
  dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), "git-tm-before-")));
  let t = 1700000000;
  const env = { ...process.env, GIT_CONFIG_GLOBAL: path.join(dir, ".none"), GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "Ada", GIT_AUTHOR_EMAIL: "ada@example.com", GIT_COMMITTER_NAME: "Ada", GIT_COMMITTER_EMAIL: "ada@example.com" };
  const git = (...a) => execFileSync("git", a, { cwd: dir, env, encoding: "utf8" }).trim();
  const commit = (name, msg) => {
    t += 86400;
    env.GIT_AUTHOR_DATE = env.GIT_COMMITTER_DATE = `@${t} +0000`;
    git("add", "-A");
    git("commit", "-q", "-m", msg);
    c[name] = git("rev-parse", "HEAD");
  };
  const lines = (...l) => l.map((x) => `${x}\n`).join("");
  git("init", "-q", "-b", "main");
  writeFileSync(path.join(dir, "f.js"), lines("a", "b", "c", "d", "e"));
  commit("one", "First version");
  // Two lines added at the top, and "c" changed.
  writeFileSync(path.join(dir, "f.js"), lines("x1", "x2", "a", "b", "C!", "d", "e"));
  commit("two", "Add a header and change c");
  // Renamed, and "d" changed.
  rmSync(path.join(dir, "f.js"));
  writeFileSync(path.join(dir, "g.js"), lines("x1", "x2", "a", "b", "C!", "D!", "e"));
  commit("three", "Rename to g.js and change d");
  repo = await openRepo(dir);
});

after(() => rmSync(dir, { recursive: true, force: true }));

test("blame gives each line's number in its commit, and where each commit's lines came from", async () => {
  const bl = await repo.blame("HEAD", "g.js");
  assert.deepEqual(bl.lines, [c.two, c.two, c.one, c.one, c.two, c.three, c.one]);
  assert.deepEqual(bl.orig, [1, 2, 1, 2, 5, 6, 5], "line numbers in each line's own commit");
  assert.deepEqual(bl.commits[c.three].previous, { hash: c.two, path: "f.js" }, "the parent, under the file's old name");
  assert.equal(bl.commits[c.three].path, "g.js");
  assert.deepEqual(bl.commits[c.two].previous, { hash: c.one, path: "f.js" });
  assert.equal(bl.commits[c.two].path, "f.js", "the name in that commit, before the rename");
  assert.equal(bl.commits[c.one].previous, undefined, "the first commit has no before");
  assert.equal(bl.commits[c.one].boundary, true);
});

test("stepping back from a blamed line lands on that line in the parent", async () => {
  const bl = await repo.blame("HEAD", "g.js");
  const textAt = async (rev, file, n) => (await repo.blob(rev, file)).content.split("\n")[n - 1];
  const step = async (i) => {
    const commit = bl.commits[bl.lines[i]];
    const { patch } = await repo.patch(commit.previous.hash, bl.lines[i], commit.path, commit.previous.path, { context: 0 });
    return lineBefore(patch, bl.orig[i]);
  };
  // "D!" (line 6), changed by the rename commit: before it, the line was "d", in f.js.
  assert.deepEqual(await step(5), { line: 6, changed: true });
  assert.equal(await textAt(c.two, "f.js", 6), "d");
  // "C!" (line 5), changed in the second commit: before it, line 3 held "c".
  assert.deepEqual(await step(4), { line: 3, changed: true });
  assert.equal(await textAt(c.one, "f.js", 3), "c");
  // "x1" was added: it maps to the top of the file, where it was inserted.
  assert.deepEqual(await step(0), { line: 1, changed: true });
});

test("lineBefore shifts lines past each hunk and maps changed lines to the lines they replaced", () => {
  // Old lines 5-6 deleted; new line 5 is old line 7.
  assert.deepEqual(lineBefore("@@ -5,2 +4,0 @@\n-a\n-b\n", 5), { line: 7, changed: false });
  assert.deepEqual(lineBefore("@@ -5,2 +4,0 @@\n-a\n-b\n", 4), { line: 4, changed: false }, "above the hunk");
  // Two lines inserted after old line 4.
  const ins = "@@ -4,0 +5,2 @@\n+x\n+y\n";
  assert.deepEqual(lineBefore(ins, 5), { line: 4, changed: true }, "an added line: the line above it");
  assert.deepEqual(lineBefore(ins, 7), { line: 5, changed: false });
  // Two lines became three: the k-th new line is the k-th old one, or the last.
  const rep = "@@ -5,2 +5,3 @@\n-a\n-b\n+A\n+B\n+C\n";
  assert.deepEqual([5, 6, 7, 8].map((n) => lineBefore(rep, n).line), [5, 6, 6, 7]);
  // Several hunks add up; counts can be left out when they're 1.
  const two = "@@ -2 +2,3 @@\n-b\n+B\n+B2\n+B3\n@@ -10,3 +12 @@\n-x\n-y\n-z\n+X\n";
  assert.deepEqual(lineBefore(two, 8), { line: 6, changed: false });
  assert.deepEqual(lineBefore(two, 12), { line: 10, changed: true });
  assert.deepEqual(lineBefore(two, 13), { line: 13, changed: false });
  assert.deepEqual(lineBefore("", 9), { line: 9, changed: false }, "no changes");
  assert.deepEqual(lineBefore("@@ -0,0 +1,3 @@\n+a\n+b\n+c\n", 2), { line: 1, changed: true }, "a new file");
});

test("the file route can ask for blame", () => {
  assert.equal(fileLinesHash("abc", "a b/f.js", { start: 6, end: 6 }, { blame: true }), "#/commit/abc/files/a%20b/f.js?lines=6&blame=1");
  assert.equal(fileLinesHash("abc", "f.js", null, { blame: true }), "#/commit/abc/files/f.js?blame=1");
  assert.equal(fileLinesHash("abc", "f.js", { start: 2, end: 4 }), "#/commit/abc/files/f.js?lines=2-4");
});
