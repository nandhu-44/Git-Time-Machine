import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { openRepo, webUrl, git, WORKTREE, GitError } from "../src/git.js";
import { makeFixture } from "./fixture.js";

let fx;
let repo;

before(async () => {
  fx = makeFixture();
  repo = await openRepo(path.join(fx.repo, "src")); // works from a subdirectory
});

after(() => rmSync(fx.dir, { recursive: true, force: true }));

test("opens the repository root from a subdirectory", () => {
  assert.equal(repo.root, fx.repo);
  assert.equal(repo.bare, false);
});

test("rejects directories that are not repositories", async () => {
  await assert.rejects(openRepo(fx.dir), /Not a git repository/);
});

test("info lists branches, tags, HEAD and working tree changes", async () => {
  const info = await repo.info();
  assert.equal(info.branch, "main");
  assert.deepEqual(info.branches.map((b) => b.name).sort(), ["feature", "main"]);
  assert.deepEqual(info.tags.map((t) => t.name).sort(), ["v0.1", "v1.0"]);
  assert.equal(info.tags.find((t) => t.name === "v1.0").annotated, true);
  assert.equal(info.changes, 2);
});

test("log returns commits newest first with parents and decorations", async () => {
  const { commits, graph, done } = await repo.log({});
  assert.equal(graph, true);
  assert.equal(done, true);
  assert.equal(commits.length, 7);
  assert.equal(commits[0].subject, "Add binary <b>file</b>");
  assert.ok(commits[0].refs.some((r) => r.type === "head" && r.name === "main"));
  assert.ok(commits[0].refs.some((r) => r.type === "tag" && r.name === "v1.0"));
  const merge = commits.find((c) => c.subject.startsWith("Merge"));
  assert.equal(merge.parents.length, 2);
});

test("log pages with skip/limit", async () => {
  const a = await repo.log({ limit: 3 });
  const b = await repo.log({ skip: 3, limit: 3 });
  assert.equal(a.commits.length, 3);
  assert.equal(a.done, false);
  assert.notEqual(a.commits[0].hash, b.commits[0].hash);
});

test("log filters by message, author and pickaxe", async () => {
  assert.deepEqual((await repo.log({ message: "RENAME" })).commits.map((c) => c.subject), ["refactor: rename a.txt"]);
  const byGrace = await repo.log({ author: "grace" });
  assert.equal(byGrace.commits.length, 1);
  assert.equal(byGrace.graph, false);
  const pick = await repo.log({ code: "there" });
  assert.deepEqual(pick.commits.map((c) => c.subject), ["Add greeting"]);
});

test("file history follows renames", async () => {
  const { commits } = await repo.log({ path: "src/greeting.txt", follow: true });
  assert.deepEqual(commits.map((c) => c.subject), ["refactor: rename a.txt", "Add greeting", "Initial commit"]);
});

test("files reports renames, binaries and line counts", async () => {
  const { commits } = await repo.log({});
  const rename = commits.find((c) => c.subject.startsWith("refactor"));
  const res = await repo.files(rename.parents[0], rename.hash);
  assert.equal(res.files.length, 1);
  assert.equal(res.files[0].status, "R");
  assert.equal(res.files[0].oldPath, "src/a.txt");
  assert.equal(res.files[0].path, "src/greeting.txt");

  const bin = commits[0];
  const binRes = await repo.files(bin.parents[0], bin.hash);
  assert.equal(binRes.files[0].binary, true);

  const root = commits[commits.length - 1];
  const rootRes = await repo.files("", root.hash);
  assert.equal(rootRes.files.length, 2);
  assert.equal(rootRes.additions, 3);
});

test("working tree comparison includes untracked files", async () => {
  const res = await repo.files("HEAD", WORKTREE);
  const byPath = Object.fromEntries(res.files.map((f) => [f.path, f]));
  assert.equal(byPath["src/greeting.txt"].status, "M");
  assert.equal(byPath["untracked.txt"].status, "?");
  const patch = await repo.patch("HEAD", WORKTREE, "untracked.txt");
  assert.match(patch.patch, /^\+new$/m);
});

test("patch returns a unified diff for one file", async () => {
  const { patch } = await repo.patch("v0.1~1", "v0.1", "src/a.txt");
  assert.match(patch, /^@@ -1,2 \+1,3 @@/m);
  assert.match(patch, /^\+there$/m);
});

const subjects = (list) => list.map((c) => c.subject);

test("travelling forward applies commits and steps along first parents", async () => {
  const r = await repo.range("v0.1", "main");
  assert.equal(r.addedCount, 5);
  assert.equal(r.removedCount, 0);
  assert.equal(r.truncated, false);
  assert.equal(r.added.length, 5);
  assert.deepEqual(r.removed, []);
  assert.deepEqual(subjects(r.path), ["docs: expand readme", "Merge branch 'feature'", "Add binary <b>file</b>"]);
  assert.equal(r.mergeBase, (await repo.resolve("v0.1")));
});

test("travelling back undoes commits and ends at the older commit", async () => {
  const r = await repo.range("main", "v0.1");
  assert.equal(r.addedCount, 0);
  assert.equal(r.removedCount, 5);
  assert.deepEqual(subjects(r.path), ["Merge branch 'feature'", "docs: expand readme", "Add greeting"]);
});

test("travelling across branches goes back to the common ancestor, then forward", async () => {
  const r = await repo.range("feature", "main~2");
  assert.equal(r.removedCount, 2);
  assert.equal(r.addedCount, 1);
  assert.deepEqual(subjects(r.path), ["feat: add feature file", "Add greeting", "docs: expand readme"]);
});

test("travelling to the same commit or the working tree has no path", async () => {
  assert.deepEqual((await repo.range("main", "main")).path, []);
  assert.deepEqual((await repo.range("main", WORKTREE)).path, []);
});

test("tree, blob and blame read historical content", async () => {
  const tree = await repo.tree("v1.0");
  assert.deepEqual(tree.entries.map((e) => e.name), ["src", "data.bin", "README.md"]);
  const blob = await repo.blob("v0.1", "src/a.txt");
  assert.equal(blob.content, "hello\nthere\nworld\n");
  assert.equal((await repo.blob("v1.0", "data.bin")).binary, true);
  const blame = await repo.blame("v1.0", "src/greeting.txt");
  assert.equal(blame.lines.length, 3);
  assert.equal(blame.commits[blame.lines[1]].subject, "Add greeting");
});

test("contains lists refs that include a commit", async () => {
  const res = await repo.containedIn("v0.1");
  assert.deepEqual(res.branches.sort(), ["feature", "main"]);
  assert.deepEqual(res.tags.sort(), ["v0.1", "v1.0"]);
});

test("insights aggregates authors and activity", async () => {
  const ins = await repo.insights();
  assert.equal(ins.total, 6); // merges excluded
  assert.equal(ins.contributorCount, 2);
  assert.equal(ins.contributors[0].name, "Ada Lovelace");
});

test("user input can never become a git option", async () => {
  for (const bad of ["--output=/tmp/pwned", "-p", "a b", "x\0y", ""]) {
    await assert.rejects(repo.resolve(bad), GitError);
  }
  await assert.rejects(repo.log({ ref: "--all" }), GitError);
  await assert.rejects(repo.files("--output=/tmp/x", "HEAD"), GitError);
});

test("webUrl converts remote URLs", () => {
  assert.equal(webUrl("git@github.com:nandhu-44/Git-Time-Machine.git"), "https://github.com/nandhu-44/Git-Time-Machine");
  assert.equal(webUrl("https://gitlab.com/group/sub/repo.git"), "https://gitlab.com/group/sub/repo");
  assert.equal(webUrl("ssh://git@example.com:2222/a/b.git"), "https://example.com/a/b");
  assert.equal(webUrl("https://user:token@github.com/a/b"), "https://github.com/a/b");
  assert.equal(webUrl("/local/path"), null);
});

test("local branches with slashes are not mistaken for remote branches", async () => {
  fx.git("branch", "topic/x", "v0.1");
  const { commits } = await repo.log({});
  const tagged = commits.find((c) => c.refs.some((r) => r.name === "v0.1"));
  assert.deepEqual(
    tagged.refs.map((r) => [r.type, r.name]).sort(),
    [["branch", "topic/x"], ["tag", "v0.1"]],
  );
});

test("untracked symlinks show their target, never files outside the repository", async (t) => {
  const outside = path.join(fx.dir, "outside");
  mkdirSync(outside, { recursive: true });
  writeFileSync(path.join(outside, "secret.txt"), "top secret\n");
  const link = path.join(fx.repo, "link.txt");
  const dirLink = path.join(fx.repo, "outdir");
  try {
    symlinkSync(path.join(outside, "secret.txt"), link);
    symlinkSync(outside, dirLink, "dir");
  } catch {
    return t.skip("symlinks are not available here");
  }
  try {
    const res = await repo.patch("HEAD", WORKTREE, "link.txt");
    assert.match(res.patch, /^new file mode 120000/);
    assert.match(res.patch, /secret\.txt/);
    assert.doesNotMatch(res.patch, /top secret/);
    await assert.rejects(repo.patch("HEAD", WORKTREE, "outdir/secret.txt"), (e) => e instanceof GitError && e.status === 400);
  } finally {
    rmSync(link, { force: true });
    rmSync(dirLink, { force: true, recursive: false });
  }
});

test("git() always resolves with a plain string, even when output is cut off", async () => {
  const out = await git(fx.repo, ["log"], { maxBytes: 20 });
  assert.equal(typeof out, "string");
  assert.equal(out.length, 20);
  const buf = await git(fx.repo, ["log"], { raw: true, maxBytes: 20 });
  assert.equal(buf.truncated, true);
});

test("reflog lists recent HEAD movements with actions and pagination", async () => {
  const p1 = await repo.reflog({ limit: 2 });
  assert.equal(p1.entries.length, 2);
  assert.equal(p1.done, false);
  assert.equal(p1.entries[0].selector, "HEAD@{0}");
  assert.equal(p1.entries[0].index, 0);
  assert.ok(p1.entries[0].action);
  assert.ok(p1.entries[0].date > 0);
  assert.equal(p1.entries[0].orphaned, false);

  const p2 = await repo.reflog({ skip: 2, limit: 2 });
  assert.equal(p2.entries.length, 2);
  assert.equal(p2.entries[0].selector, "HEAD@{2}");
  assert.equal(p2.entries[0].index, 2);
});

test("reflog marks commits unreachable from any branch or tag as orphaned", async () => {
  const tmp = makeFixture();
  try {
    const r = await openRepo(tmp.repo);
    // Create a commit on main, then hard-reset back so it becomes orphaned in the reflog.
    writeFileSync(path.join(tmp.repo, "lost.txt"), "important work\n");
    await git(tmp.repo, ["add", "lost.txt"]);
    await git(tmp.repo, ["-c", "user.name=Ada", "-c", "user.email=ada@example.com", "commit", "-m", "Lost commit"]);
    const lostHash = (await git(tmp.repo, ["rev-parse", "HEAD"])).trim();
    await git(tmp.repo, ["reset", "--hard", "HEAD~1"]);

    const res = await r.reflog({ limit: 10 });
    assert.equal(res.entries[0].action, "reset");
    assert.equal(res.entries[0].orphaned, false);

    const lostEntry = res.entries.find((e) => e.hash === lostHash);
    assert.ok(lostEntry, "lost commit should appear in reflog");
    assert.equal(lostEntry.action, "commit");
    assert.equal(lostEntry.orphaned, true);
    assert.equal(lostEntry.subject, "Lost commit");
  } finally {
    rmSync(tmp.dir, { recursive: true, force: true });
  }
});


test("git() allowExit returns listed exit codes with stdout instead of failing", async () => {
  const ok = await git(fx.repo, ["merge-base", "--is-ancestor", "HEAD~1", "HEAD"], { allowExit: [1] });
  assert.deepEqual(ok, { stdout: "", code: 0 });
  const no = await git(fx.repo, ["merge-base", "--is-ancestor", "HEAD", "HEAD~1"], { allowExit: [1] });
  assert.equal(no.code, 1);
  // Real failures (128) still reject.
  await assert.rejects(git(fx.repo, ["rev-parse", "--verify", "no-such-ref-at-all"], { allowExit: [1] }), GitError);
  // Without allowExit nothing changes for existing callers.
  assert.equal(typeof (await git(fx.repo, ["rev-parse", "HEAD"])), "string");
});

test("a commit's branches and tags are fresh even though the commit itself is cached", async () => {
  const { makeFixture } = await import("./fixture.js");
  const { rmSync } = await import("node:fs");
  const fx = makeFixture();
  try {
    const repo = await openRepo(fx.repo);
    const head = (await repo.commit("HEAD")).hash;
    assert.ok(!(await repo.commit(head)).refs.some((r) => r.name === "fresh-branch"));
    fx.git("branch", "fresh-branch", head);
    assert.ok((await repo.commit(head)).refs.some((r) => r.type === "branch" && r.name === "fresh-branch"), "new branch shows up");
    fx.git("branch", "-D", "fresh-branch");
    assert.ok(!(await repo.commit(head)).refs.some((r) => r.name === "fresh-branch"), "and goes away");
  } finally {
    rmSync(fx.dir, { recursive: true, force: true });
  }
});

test("staged and not-staged changes come apart through INDEX, with counts and untracked files", async () => {
  const { mkdtempSync, realpathSync, writeFileSync: write, rmSync: rm } = await import("node:fs");
  const os = (await import("node:os")).default;
  const { execFileSync } = await import("node:child_process");
  const { INDEX } = await import("../src/git.js");
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), "git-tm-index-")));
  const env = { ...process.env, GIT_CONFIG_GLOBAL: path.join(dir, ".none"), GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "A", GIT_AUTHOR_EMAIL: "a@example.com", GIT_COMMITTER_NAME: "A", GIT_COMMITTER_EMAIL: "a@example.com" };
  const g = (...a) => execFileSync("git", a, { cwd: dir, env }).toString();
  try {
    g("init", "-q", "-b", "main");
    write(path.join(dir, "a.txt"), "one\n");
    write(path.join(dir, "b.txt"), "bee\n");
    g("add", "-A");
    g("commit", "-q", "-m", "init");
    write(path.join(dir, "a.txt"), "one\nstaged\n");
    g("add", "a.txt");
    write(path.join(dir, "a.txt"), "one\nstaged\nnot staged\n"); // the same file in both groups
    write(path.join(dir, "b.txt"), "bee changed\n");
    write(path.join(dir, "new.txt"), "untracked\n");

    const repo = await openRepo(dir);
    const info = await repo.info();
    assert.deepEqual([info.changes, info.staged, info.unstaged, info.untracked], [3, 1, 2, 1]);

    const staged = await repo.files("HEAD", INDEX);
    assert.deepEqual(staged.files.map((f) => f.path), ["a.txt"]);
    assert.match((await repo.patch("HEAD", INDEX, "a.txt")).patch, /\+staged\n(?!.*not staged)/s);

    const notStaged = await repo.files(INDEX, WORKTREE);
    assert.deepEqual(notStaged.files.map((f) => `${f.status} ${f.path}`).sort(), ["? new.txt", "M a.txt", "M b.txt"]);
    const p = (await repo.patch(INDEX, WORKTREE, "a.txt")).patch;
    assert.match(p, /\+not staged/);
    assert.doesNotMatch(p, /^\+staged/m, "already-staged lines aren't repeated");
    assert.match((await repo.patch(INDEX, WORKTREE, "new.txt")).patch, /\+untracked/);

    assert.equal((await repo.blob(INDEX, "a.txt")).content, "one\nstaged\n", "the staged copy of a file");
    await assert.rejects(repo.files(INDEX, "HEAD"), /only be compared with the working tree/);
    await assert.rejects(repo.tree(INDEX), /Pick a commit/);
    // The whole picture is still available for time travel to the working tree.
    assert.equal((await repo.files("HEAD", WORKTREE)).files.length, 3);
  } finally {
    rm(dir, { recursive: true, force: true });
  }
});

test("stashes are listed newest first and never show up as History commits", async () => {
  const { mkdtempSync, realpathSync, writeFileSync: write, rmSync: rm } = await import("node:fs");
  const os = (await import("node:os")).default;
  const { execFileSync } = await import("node:child_process");
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), "git-tm-stash-")));
  const env = { ...process.env, GIT_CONFIG_GLOBAL: path.join(dir, ".none"), GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "A", GIT_AUTHOR_EMAIL: "a@example.com", GIT_COMMITTER_NAME: "A", GIT_COMMITTER_EMAIL: "a@example.com" };
  const g = (...a) => execFileSync("git", a, { cwd: dir, env }).toString().trim();
  try {
    g("init", "-q", "-b", "main");
    write(path.join(dir, "a.txt"), "one\n");
    g("add", "-A");
    g("commit", "-q", "-m", "init");
    write(path.join(dir, "a.txt"), "first stash\n");
    g("stash", "push", "-q", "-m", "try the first idea");
    write(path.join(dir, "a.txt"), "second stash\n");
    g("stash", "push", "-q");

    const repo = await openRepo(dir);
    const { stashes } = await repo.info();
    assert.equal(stashes.length, 2);
    assert.deepEqual(stashes.map((s) => s.ref), ["stash@{0}", "stash@{1}"]);
    assert.match(stashes[0].message, /^WIP on main/);
    assert.equal(stashes[1].message, "On main: try the first idea");
    assert.equal(stashes[0].hash, g("rev-parse", "stash@{0}"));
    assert.ok(stashes[0].date > 0);

    const log = await repo.log({});
    assert.ok(!log.commits.some((c) => stashes.some((s) => s.hash === c.hash)), "stash commits aren't History rows");
    const files = await repo.files(`${stashes[1].hash}^1`, stashes[1].hash);
    assert.deepEqual(files.files.map((f) => f.path), ["a.txt"], "a stash's changes against where it was made");
  } finally {
    rm(dir, { recursive: true, force: true });
  }
});
