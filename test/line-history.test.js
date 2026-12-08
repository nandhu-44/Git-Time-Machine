// Line history: Repo.lineHistory (git log -L) and the /api/lines route.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { openRepo, WORKTREE } from "../src/git.js";
import { createApiHandler } from "../src/server.js";
import { makeFixture } from "./fixture.js";

let fx;
let repo;
let dir; // a second repository with a merge and a rename inside the tracked lines
let other;

before(async () => {
  fx = makeFixture();
  repo = await openRepo(path.join(fx.repo, "src"));

  dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), "git-tm-lines-")));
  let t = 1700000000;
  const env = { ...process.env, GIT_CONFIG_GLOBAL: path.join(dir, ".none"), GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "Ada", GIT_AUTHOR_EMAIL: "ada@example.com", GIT_COMMITTER_NAME: "Ada", GIT_COMMITTER_EMAIL: "ada@example.com" };
  const g = (...args) => {
    t += 3600;
    env.GIT_AUTHOR_DATE = env.GIT_COMMITTER_DATE = `@${t} +0000`;
    return execFileSync("git", args, { cwd: dir, env, stdio: "pipe" }).toString();
  };
  const write = (f, lines) => writeFileSync(path.join(dir, f), lines.map((l) => `${l}\n`).join(""));
  g("init", "-q", "-b", "main");
  write("f.txt", ["l1", "l2", "", "l4", "l5", "l6"]);
  g("add", ".");
  g("commit", "-q", "-m", "base");
  g("checkout", "-q", "-b", "side");
  write("f.txt", ["l1", "l2", "", "l4", "L5 side", "l6"]);
  g("commit", "-q", "-am", "side: change line 5");
  g("checkout", "-q", "main");
  write("f.txt", ["l1", "L2 main", "", "l4", "l5", "l6"]);
  g("commit", "-q", "-am", "main: change line 2");
  g("merge", "-q", "--no-edit", "side");
  g("mv", "f.txt", "g.txt");
  write("g.txt", ["l1", "L2 main", "", "L4 renamed", "L5 side", "l6"]);
  g("commit", "-q", "-am", "rename f.txt to g.txt and change line 4");
  other = await openRepo(dir);
});

after(() => {
  rmSync(fx.dir, { recursive: true, force: true });
  rmSync(dir, { recursive: true, force: true });
});

test("line history lists the commits that changed the lines, newest first, with just those lines' diff", async () => {
  const res = await repo.lineHistory({ path: "src/greeting.txt", start: 2 });
  assert.equal(res.rev, (await repo.resolve("HEAD")));
  assert.equal(res.path, "src/greeting.txt");
  assert.deepEqual([res.start, res.end], [2, 2]);
  assert.equal(res.done, true);
  assert.deepEqual(res.commits.map((c) => c.subject), ["Add greeting"]);
  const [c] = res.commits;
  assert.match(c.hash, /^[0-9a-f]{40}$/);
  assert.equal(c.author, "Ada Lovelace");
  assert.equal(c.email, "ada@example.com");
  assert.equal(typeof c.date, "number");
  // Newer git (2.56 in CI) adds an "index <old>..<new> <mode>" line to -L diffs; 2.43 doesn't.
  assert.match(c.patch, /^diff --git a\/src\/a\.txt b\/src\/a\.txt\n(index [0-9a-f]+\.\.[0-9a-f]+( \d+)?\n)?--- a\/src\/a\.txt\n\+\+\+ b\/src\/a\.txt\n@@ -2,0 \+2,1 @@\n\+there\n$/);
  assert.equal(c.path, "src/a.txt");
});

test("it follows the lines back through a rename", async () => {
  const res = await repo.lineHistory({ path: "src/greeting.txt", start: 1, end: 3 });
  assert.deepEqual(res.commits.map((c) => c.subject), ["Add greeting", "Initial commit"]);
  // Both commits are from before src/a.txt became src/greeting.txt.
  assert.deepEqual(res.commits.map((c) => c.path), ["src/a.txt", "src/a.txt"]);
  const first = res.commits[1];
  assert.match(first.patch, /\n--- \/dev\/null\n/);
  assert.equal(first.oldPath, undefined);
  assert.deepEqual(first.parents, []);
});

test("a rename that changes the lines shows both names; a merge comes without a diff", async () => {
  const res = await other.lineHistory({ path: "g.txt", start: 2, end: 5 });
  const subjects = res.commits.map((c) => c.subject);
  assert.equal(subjects[0], "rename f.txt to g.txt and change line 4");
  assert.deepEqual(new Set(subjects), new Set(["rename f.txt to g.txt and change line 4", "Merge branch 'side'", "side: change line 5", "main: change line 2", "base"]));
  const renamed = res.commits[0];
  assert.equal(renamed.path, "g.txt");
  assert.equal(renamed.oldPath, "f.txt");
  assert.match(renamed.patch, /\n-l4\n\+L4 renamed\n/);
  // The blank third line stays a context line (" "), not an empty line the diff view would drop.
  assert.match(renamed.patch, /\n \n/);
  const merge = res.commits.find((c) => c.subject.startsWith("Merge"));
  assert.equal(merge.parents.length, 2);
  assert.equal(merge.patch, "");
  assert.equal(merge.path, undefined);
  assert.equal(res.commits.find((c) => c.subject.startsWith("side")).path, "f.txt");
});

test("line history pages with skip and limit", async () => {
  const a = await other.lineHistory({ path: "g.txt", start: 2, end: 5, limit: 2 });
  const b = await other.lineHistory({ path: "g.txt", start: 2, end: 5, skip: 2, limit: 2 });
  const c = await other.lineHistory({ path: "g.txt", start: 2, end: 5, skip: 4, limit: 2 });
  assert.equal(a.commits.length, 2);
  assert.equal(a.done, false);
  assert.equal(b.commits.length, 2);
  assert.deepEqual(c.commits.map((x) => x.subject), ["base"]);
  assert.equal(c.done, true);
  const all = [...a.commits, ...b.commits, ...c.commits].map((x) => x.hash);
  assert.equal(new Set(all).size, 5);
});

test("a reversed range is read the right way round, and the end defaults to the start", async () => {
  const res = await repo.lineHistory({ path: "src/greeting.txt", start: 3, end: 1 });
  assert.deepEqual([res.start, res.end], [1, 3]);
  const one = await repo.lineHistory({ path: "src/greeting.txt", start: 3 });
  assert.deepEqual([one.start, one.end], [3, 3]);
  // An older revision's own line numbers: line 2 of the first commit is "world".
  const old = await repo.lineHistory({ rev: "HEAD~4", path: "src/a.txt", start: 2 });
  assert.deepEqual(old.commits.map((c) => c.subject), ["Initial commit"]);
});

test("bad ranges, paths and revisions are refused with a clear message", async () => {
  const lh = (o) => repo.lineHistory({ path: "src/greeting.txt", start: 1, ...o });
  await assert.rejects(lh({ start: 0 }), { status: 400, message: "Invalid line range" });
  await assert.rejects(lh({ start: 1.5 }), { status: 400, message: "Invalid line range" });
  await assert.rejects(lh({ start: "two" }), { status: 400, message: "Invalid line range" });
  await assert.rejects(lh({ start: 2, end: -1 }), { status: 400, message: "Invalid line range" });
  await assert.rejects(lh({ start: 40 }), /has only 3 lines/);
  await assert.rejects(lh({ path: "nope.txt" }), /There is no path nope.txt/);
  await assert.rejects(lh({ path: "" }), { status: 400 });
  await assert.rejects(lh({ rev: WORKTREE }), { status: 400 });
  await assert.rejects(lh({ rev: "--output=x" }), /Invalid revision/);
});

test("a path can never become a git option", async () => {
  // The path goes inside -L's own argument, so "--output=…" is just a file name that doesn't exist.
  await assert.rejects(repo.lineHistory({ path: "--output=pwned.txt", start: 1 }), /There is no path/);
  await assert.rejects(repo.lineHistory({ path: "-p", start: 1 }), /There is no path/);
  assert.equal(existsSync(path.join(fx.repo, "pwned.txt")), false);
  assert.equal(existsSync(path.join(fx.repo, "src", "pwned.txt")), false);
});

// git prints these names as they are in -L diffs; if a future git quotes them like other diffs, the
// names are unquoted, so this keeps passing either way.
test("file names with spaces, colons, quotes and tabs come back exactly", { skip: process.platform === "win32" && "Windows file names can't hold quotes or tabs" }, async () => {
  const env = { ...process.env, GIT_CONFIG_GLOBAL: path.join(dir, ".none"), GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "Ada", GIT_AUTHOR_EMAIL: "ada@example.com", GIT_COMMITTER_NAME: "Ada", GIT_COMMITTER_EMAIL: "ada@example.com" };
  const g = (...args) => execFileSync("git", args, { cwd: dir, env, stdio: "pipe" });
  for (const name of ['we:ird name ü.txt', 'say "hi"\tnow.txt']) {
    writeFileSync(path.join(dir, name), "one\ntwo\n");
    g("add", "--", name);
    g("commit", "-q", "-m", `add ${name}`);
    const res = await other.lineHistory({ path: name, start: 2 });
    assert.deepEqual(res.commits.map((c) => c.path), [name], name);
    assert.match(res.commits[0].patch, /\n\+two\n/);
  }
});

test("GET /api/lines returns the history with avatars, and checks its parameters", async () => {
  const api = createApiHandler(repo);
  const res = await api.handle({ path: "/api/lines", query: { path: "src/greeting.txt", start: "1", end: "3", limit: "1" } });
  assert.equal(res.status, 200);
  assert.deepEqual(res.data.commits.map((c) => c.subject), ["Add greeting"]);
  assert.equal(res.data.done, false);
  assert.ok("ada@example.com" in res.data.avatars);
  const more = await api.handle({ path: "/api/lines", query: { path: "src/greeting.txt", start: "1", end: "3", skip: "1" } });
  assert.deepEqual(more.data.commits.map((c) => c.subject), ["Initial commit"]);

  assert.equal((await api.handle({ path: "/api/lines", query: { path: "src/greeting.txt" } })).data.error, "Missing parameter: start");
  assert.equal((await api.handle({ path: "/api/lines", query: { start: "1" } })).data.error, "Missing parameter: path");
  assert.equal((await api.handle({ path: "/api/lines", query: { path: "src/greeting.txt", start: "x" } })).status, 400);
});

test("hidden emails stay hidden in line history", async () => {
  const api = createApiHandler(repo, { emails: false });
  const res = await api.handle({ path: "/api/lines", query: { path: "src/greeting.txt", start: "2" } });
  assert.equal(res.status, 200);
  assert.match(res.data.commits[0].email, /^hidden:[0-9a-f]{12}$/);
  assert.doesNotMatch(JSON.stringify(res.data), /ada@example\.com/);
});

// ---------------------------------------------------------------- the page's routes and ranges

const { parseLineRange, formatLineRange, lineRangeLabel, linesHash, fileLinesHash, linesRoute, newSideRange } = await import("../src/public/js/lines.js");
const { splitHash, decodePart } = await import("../src/public/js/route.js");

test("line ranges read and print as 12 or 12-18", () => {
  assert.deepEqual(parseLineRange("12"), { start: 12, end: 12 });
  assert.deepEqual(parseLineRange("12-18"), { start: 12, end: 18 });
  assert.deepEqual(parseLineRange("18-12"), { start: 12, end: 18 });
  for (const bad of [null, "", "0", "3-0", "-4", "1-2-3", "a", "1e3", "12 - 18", "9999999999"]) assert.equal(parseLineRange(bad), null, String(bad));
  assert.equal(formatLineRange({ start: 4, end: 4 }), "4");
  assert.equal(formatLineRange({ start: 4, end: 9 }), "4-9");
  assert.equal(lineRangeLabel({ start: 4, end: 4 }), "line 4");
  assert.equal(lineRangeLabel({ start: 4, end: 9 }), "lines 4–9");
});

test("a line history route survives odd branch and file names", () => {
  for (const [rev, path] of [["main", "src/app.js"], ["feature/x", "a b/100% #1?.txt"], ["v1.0", "ünï/çødé.js"]]) {
    const hash = linesHash({ rev, path, start: 3, end: 7, local: { start: 5, end: 9 } });
    const { view, rest, params } = splitHash(hash);
    assert.equal(view, "lines");
    assert.deepEqual(linesRoute(rest, params), { rev, path, start: 3, end: 7, local: { start: 5, end: 9 }, fn: null }, path);
  }
  const { rest, params } = splitHash(linesHash({ rev: "HEAD", path: "f.txt", start: 2 }));
  assert.deepEqual(linesRoute(rest, params), { rev: "HEAD", path: "f.txt", start: 2, end: 2, local: null, fn: null });
  const route = (h) => {
    const s = splitHash(h);
    return linesRoute(s.rest, s.params);
  };
  assert.equal(route("#/lines/HEAD/f.txt"), null, "no lines");
  assert.equal(route("#/lines/HEAD?lines=2"), null, "no path");
  // The function's name comes back for the title; anything that isn't a short single line is dropped.
  assert.equal(route(linesHash({ rev: "HEAD", path: "f.js", start: 4, end: 9, fn: "onFileChange()" })).fn, "onFileChange()");
  assert.equal(route("#/lines/HEAD/f.js?lines=4&fn=a%0Ab").fn, null);
  assert.equal(route(`#/lines/HEAD/f.js?lines=4&fn=${"x".repeat(121)}`).fn, null);
});

test("VS Code writes the same line history route as the page, so the page reads it back exactly", () => {
  const { lineHistoryHash } = createRequire(import.meta.url)("../vscode/webview-html.cjs");
  for (const spec of [
    { rev: "a".repeat(40), path: "src/app.js", start: 3, end: 7, local: { start: 5, end: 9 }, fn: null },
    { rev: "feature/x", path: "a b/100% #1?.txt", start: 2, end: 2, local: null, fn: null },
    { rev: "HEAD", path: "ünï/çødé.js", start: 1, end: 4, local: { start: 6, end: 6 }, fn: "load()" },
    { rev: "HEAD", path: "repo.py", start: 3, end: 40, local: null, fn: "class Repo & <Friends>?" },
  ]) {
    assert.equal(lineHistoryHash(spec), linesHash(spec), spec.path);
    const { rest, params } = splitHash(lineHistoryHash(spec));
    assert.deepEqual(linesRoute(rest, params), spec);
  }
  assert.equal(lineHistoryHash({ rev: "HEAD", path: "dir/a\\b.txt", start: 2 }), "#/lines/HEAD/dir/a%5Cb.txt?lines=2", "a backslash is part of the name");
});

test("a commit's file route keeps each part decoded once, so a % in a name works", () => {
  const hash = fileLinesHash("abc123", "docs/100% done.md", { start: 2, end: 4 });
  assert.equal(hash, "#/commit/abc123/files/docs/100%25%20done.md?lines=2-4");
  const { view, rest, params } = splitHash(hash);
  assert.equal(view, "commit");
  assert.equal(rest.slice(2).map(decodePart).join("/"), "docs/100% done.md");
  assert.deepEqual(parseLineRange(params.get("lines")), { start: 2, end: 4 });
  assert.equal(fileLinesHash("abc123", "a.txt"), "#/commit/abc123/files/a.txt");
  assert.equal(decodePart("100%"), "100%", "a malformed escape is kept rather than thrown");
  assert.deepEqual(splitHash(""), { view: "", rest: [], params: new URLSearchParams() });
});

test("a diff's new side gives the lines to show in that commit's file", () => {
  assert.deepEqual(newSideRange("@@ -2,4 +2,4 @@\n l2\n"), { start: 2, end: 5 });
  assert.deepEqual(newSideRange("@@ -0,0 +1 @@\n+x\n"), { start: 1, end: 1 });
  assert.deepEqual(newSideRange("@@ -1,2 +3,2 @@\n x\n@@ -9 +10,3 @@\n y\n"), { start: 3, end: 12 });
  assert.equal(newSideRange("@@ -4,2 +3,0 @@\n-a\n-b\n"), null, "the lines are gone");
  assert.equal(newSideRange(""), null);
});
