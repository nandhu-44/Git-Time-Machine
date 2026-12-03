import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { openRepo, GitError } from "../src/git.js";
import { planEdit, applyEdit, listBackups, undoEdit } from "../src/edit.js";

// Each test gets its own small linear repository: A -> B -> C on main.
function makeRepo() {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), "git-tm-edit-")));
  const root = path.join(dir, "repo");
  mkdirSync(root);
  let t = 1700000000;
  const env = { ...process.env, GIT_CONFIG_GLOBAL: path.join(dir, ".no-global"), GIT_CONFIG_NOSYSTEM: "1" };
  const git = (...args) => execFileSync("git", args, { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
  const write = (files) => {
    for (const [f, content] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
      writeFileSync(path.join(root, f), content);
    }
  };
  const commit = (message, files = {}) => {
    write(files);
    git("add", "-A");
    t += 60;
    execFileSync("git", ["commit", "-q", "--allow-empty", "-m", message], {
      cwd: root,
      env: { ...env, GIT_AUTHOR_DATE: `@${t} +0200`, GIT_COMMITTER_DATE: `@${t} +0200` },
    });
    return git("rev-parse", "HEAD");
  };
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Ada Lovelace");
  git("config", "user.email", "ada@example.com");
  git("config", "commit.gpgsign", "false");
  git("config", "core.autocrlf", "false");
  const A = commit("A: add f", { "f.txt": "one\ntwo\nthree\n" });
  const B = commit("B: change two", { "f.txt": "one\nTWO\nthree\n" });
  const C = commit("C: add g", { "g.txt": "g\n" });
  return { dir, root, git, write, commit, A, B, C, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

const subjects = (fx, ref = "main") => fx.git("log", "--format=%s", ref).split("\n");
const tree = (fx, rev) => fx.git("rev-parse", `${rev}^{tree}`);
const mergeTreeWorks = (() => {
  const m = execFileSync("git", ["version"]).toString().match(/(\d+)\.(\d+)/);
  return Number(m[1]) > 2 || (Number(m[1]) === 2 && Number(m[2]) >= 40);
})();

test("reword rewrites the message, keeps trees and authors, and replays later commits", async () => {
  const fx = makeRepo();
  try {
    const repo = await openRepo(fx.root);
    const authorBefore = fx.git("log", "-1", "--format=%an|%ae|%ad", "--date=raw", fx.B);
    const plan = await planEdit(repo, { type: "reword", commit: fx.B, message: "B: uppercase two\n\nWith a body." });
    assert.equal(plan.oldTip, fx.C);
    assert.equal(plan.rewritten.length, 2);
    assert.equal(plan.pushed.length, 0);
    assert.equal(fx.git("rev-parse", "main"), fx.C, "planning moves nothing");

    const res = await applyEdit(repo, plan);
    assert.deepEqual(subjects(fx), ["C: add g", "B: uppercase two", "A: add f"]);
    assert.equal(tree(fx, "main"), tree(fx, fx.C));
    assert.equal(fx.git("log", "-1", "--format=%an|%ae|%ad", "--date=raw", "main~1"), authorBefore);
    assert.equal(fx.git("log", "-1", "--format=%b", "main~1"), "With a body.");
    assert.equal(fx.git("rev-parse", "main~2"), fx.A, "commits before the target are untouched");

    const backups = await listBackups(repo);
    assert.equal(backups[0].id, res.id);
    assert.equal(backups[0].canUndo, true);
    assert.equal(fx.git("rev-parse", `refs/git-tm/backups/${res.id}`), fx.C);
  } finally {
    fx.cleanup();
  }
});

test("change author keeps the date unless given, and keeps the time zone", async () => {
  const fx = makeRepo();
  try {
    const repo = await openRepo(fx.root);
    await applyEdit(repo, await planEdit(repo, { type: "author", commit: fx.A, author: { name: "Grace Hopper", email: "grace@example.com" } }));
    assert.equal(fx.git("log", "-1", "--format=%an <%ae> %ad", "--date=raw", "main~2"), "Grace Hopper <grace@example.com> 1700000060 +0200");
    assert.equal(tree(fx, "main"), tree(fx, fx.C));

    await applyEdit(repo, await planEdit(repo, { type: "author", commit: "main~2", author: { name: "Grace Hopper", email: "grace@example.com", date: 1600000000 } }));
    assert.equal(fx.git("log", "-1", "--format=%ad", "--date=raw", "main~2"), "1600000000 +0200");

    await assert.rejects(planEdit(repo, { type: "author", commit: "main", author: { name: "Evil\nInjected: x", email: "e@x" } }), /isn't allowed|aren't allowed/);
    await assert.rejects(planEdit(repo, { type: "author", commit: "main", author: { name: "Ok", email: "a<b>@x" } }), /aren't allowed/);
  } finally {
    fx.cleanup();
  }
});

test("squash folds a commit into its parent without changing the final tree", async () => {
  const fx = makeRepo();
  try {
    const repo = await openRepo(fx.root);
    const plan = await planEdit(repo, { type: "squash", commit: fx.C });
    await applyEdit(repo, plan);
    assert.deepEqual(subjects(fx), ["B: change two", "A: add f"]);
    assert.match(fx.git("log", "-1", "--format=%B", "main"), /B: change two\n\nC: add g/);
    assert.equal(tree(fx, "main"), tree(fx, fx.C));

    await assert.rejects(planEdit(repo, { type: "squash", commit: fx.A }), /no parent/);
  } finally {
    fx.cleanup();
  }
});

test("drop removes a commit's changes and replays the rest", { skip: !mergeTreeWorks && "needs git 2.40+" }, async () => {
  const fx = makeRepo();
  try {
    const repo = await openRepo(fx.root);
    await applyEdit(repo, await planEdit(repo, { type: "drop", commit: fx.B }));
    assert.deepEqual(subjects(fx), ["C: add g", "A: add f"]);
    assert.equal(fx.git("show", "main:f.txt"), "one\ntwo\nthree");
    assert.equal(fx.git("show", "main:g.txt"), "g");
    assert.equal(readFileSync(path.join(fx.root, "f.txt"), "utf8").replace(/\r\n/g, "\n"), "one\ntwo\nthree\n", "the checked-out working tree follows");

    await assert.rejects(planEdit(repo, { type: "drop", commit: fx.A }), /first commit/);
  } finally {
    fx.cleanup();
  }
});

test("a conflicting drop changes nothing and names the files", { skip: !mergeTreeWorks && "needs git 2.40+" }, async () => {
  const fx = makeRepo();
  try {
    const D = fx.commit("D: change two again", { "f.txt": "one\nTwo!\nthree\n" });
    const repo = await openRepo(fx.root);
    await assert.rejects(planEdit(repo, { type: "drop", commit: fx.B }), (e) => {
      assert.ok(e instanceof GitError);
      assert.equal(e.status, 409);
      assert.deepEqual(e.conflicts, ["f.txt"]);
      return true;
    });
    assert.equal(fx.git("rev-parse", "main"), D);
    assert.equal(fx.git("status", "--porcelain"), "");
  } finally {
    fx.cleanup();
  }
});

test("revert adds a commit that undoes another, without rewriting", { skip: !mergeTreeWorks && "needs git 2.40+" }, async () => {
  const fx = makeRepo();
  try {
    const repo = await openRepo(fx.root);
    const plan = await planEdit(repo, { type: "revert", commit: fx.B });
    assert.equal(plan.rewritten.length, 0);
    assert.equal(plan.added.length, 1);
    await applyEdit(repo, plan);
    assert.equal(fx.git("rev-parse", "main~1"), fx.C);
    assert.equal(fx.git("log", "-1", "--format=%s", "main"), 'Revert "B: change two"');
    assert.equal(fx.git("show", "main:f.txt"), "one\ntwo\nthree");
    await assert.rejects(planEdit(repo, { type: "revert", commit: fx.B }), /already undone/);
  } finally {
    fx.cleanup();
  }
});

test("pushed commits need explicit confirmation", async () => {
  const fx = makeRepo();
  try {
    fx.git("update-ref", "refs/remotes/origin/main", fx.C);
    const repo = await openRepo(fx.root);
    const plan = await planEdit(repo, { type: "reword", commit: fx.B, message: "B again" });
    assert.deepEqual(plan.pushed, ["origin/main"]);
    assert.ok(plan.warnings.some((w) => /already on origin\/main/.test(w)));
    await assert.rejects(applyEdit(repo, plan), /Confirm/);
    assert.equal(fx.git("rev-parse", "main"), fx.C);
    await applyEdit(repo, plan, { allowPushed: true });
    assert.notEqual(fx.git("rev-parse", "main"), fx.C);
  } finally {
    fx.cleanup();
  }
});

test("a plan goes stale when the branch moves, and nothing changes", async () => {
  const fx = makeRepo();
  try {
    const repo = await openRepo(fx.root);
    const plan = await planEdit(repo, { type: "reword", commit: fx.B, message: "B again" });
    const D = fx.commit("D: new work", { "h.txt": "h\n" });
    await assert.rejects(applyEdit(repo, plan), /changed since/);
    assert.equal(fx.git("rev-parse", "main"), D);
    assert.equal((await listBackups(repo)).length, 0, "no backup is left behind for a failed apply");
  } finally {
    fx.cleanup();
  }
});

test("edits are refused while git is in the middle of an operation", async () => {
  const fx = makeRepo();
  try {
    writeFileSync(path.join(fx.root, ".git", "MERGE_HEAD"), fx.B + "\n");
    const repo = await openRepo(fx.root);
    await assert.rejects(planEdit(repo, { type: "reword", commit: fx.B, message: "x" }), /middle of a merge/);
  } finally {
    fx.cleanup();
  }
});

test("a branch checked out in another worktree is not moved", async () => {
  const fx = makeRepo();
  try {
    fx.git("worktree", "add", "-q", "-b", "other", path.join(fx.dir, "wt"), fx.C);
    const repo = await openRepo(fx.root);
    const plan = await planEdit(repo, { type: "reword", branch: "other", commit: fx.B, message: "B again" });
    await assert.rejects(applyEdit(repo, plan), /another worktree/);
    assert.equal(fx.git("rev-parse", "other"), fx.C);
  } finally {
    fx.cleanup();
  }
});

test("tree-preserving edits on the checked-out branch keep staged and unstaged changes", async () => {
  const fx = makeRepo();
  try {
    fx.write({ "f.txt": "staged change\n" });
    fx.git("add", "f.txt");
    fx.write({ "g.txt": "unstaged change\n" });
    const before = fx.git("status", "--porcelain");
    const repo = await openRepo(fx.root);
    await applyEdit(repo, await planEdit(repo, { type: "reword", commit: fx.B, message: "B again" }));
    assert.equal(fx.git("status", "--porcelain"), before);
    assert.equal(fx.git("diff", "--cached", "--name-only"), "f.txt");
    assert.equal(fx.git("diff", "--name-only"), "g.txt");
  } finally {
    fx.cleanup();
  }
});

test("tree-changing edits on the checked-out branch refuse staged changes but keep unstaged ones", { skip: !mergeTreeWorks && "needs git 2.40+" }, async () => {
  const fx = makeRepo();
  try {
    const repo = await openRepo(fx.root);
    fx.write({ "g.txt": "staged\n" });
    fx.git("add", "g.txt");
    await assert.rejects(applyEdit(repo, await planEdit(repo, { type: "drop", commit: fx.B })), /staged changes/);
    assert.equal(fx.git("rev-parse", "main"), fx.C);
    assert.equal(fx.git("diff", "--cached", "--name-only"), "g.txt", "nothing was unstaged");

    fx.git("reset", "-q");
    await applyEdit(repo, await planEdit(repo, { type: "drop", commit: fx.B }));
    assert.equal(readFileSync(path.join(fx.root, "g.txt"), "utf8"), "staged\n", "unstaged change kept");
    assert.equal(fx.git("show", "main:f.txt"), "one\ntwo\nthree");
  } finally {
    fx.cleanup();
  }
});

test("undo restores the old timeline, and the undo can be undone", async () => {
  const fx = makeRepo();
  try {
    const repo = await openRepo(fx.root);
    const res = await applyEdit(repo, await planEdit(repo, { type: "reword", commit: fx.B, message: "B again" }));
    const rewritten = fx.git("rev-parse", "main");
    const undo = await undoEdit(repo, res.id);
    assert.equal(fx.git("rev-parse", "main"), fx.C);
    const list = await listBackups(repo);
    assert.equal(list[0].op, "undo");
    assert.equal(list[1].canUndo, false, "the original edit is no longer the current state");
    await undoEdit(repo, undo.id);
    assert.equal(fx.git("rev-parse", "main"), rewritten);
  } finally {
    fx.cleanup();
  }
});

test("undo refuses when the branch moved, but can restore as a new branch", async () => {
  const fx = makeRepo();
  try {
    const repo = await openRepo(fx.root);
    const res = await applyEdit(repo, await planEdit(repo, { type: "reword", commit: fx.B, message: "B again" }));
    fx.commit("D: later work", { "h.txt": "h\n" });
    await assert.rejects(undoEdit(repo, res.id), /moved/);
    await assert.rejects(undoEdit(repo, res.id, { newBranch: "bad..name" }), /Invalid branch name/);
    await assert.rejects(undoEdit(repo, res.id, { newBranch: "main" }), /already exists/);
    const out = await undoEdit(repo, res.id, { newBranch: "rescue/old-timeline" });
    assert.equal(out.branch, "rescue/old-timeline");
    assert.equal(fx.git("rev-parse", "rescue/old-timeline"), fx.C);
    await assert.rejects(undoEdit(repo, "../../HEAD"), /Invalid backup id/);
  } finally {
    fx.cleanup();
  }
});

test("backups use flat ref names and the log is written atomically", async () => {
  const fx = makeRepo();
  try {
    fx.git("branch", "feat", fx.C);
    fx.git("branch", "feature/x", fx.C);
    const repo = await openRepo(fx.root);
    const a = await applyEdit(repo, await planEdit(repo, { type: "reword", branch: "feat", commit: fx.B, message: "B on feat" }));
    const b = await applyEdit(repo, await planEdit(repo, { type: "reword", branch: "feature/x", commit: fx.B, message: "B on feature/x" }));
    const refs = fx.git("for-each-ref", "--format=%(refname)", "refs/git-tm/backups/").split("\n");
    assert.deepEqual(refs.sort(), [`refs/git-tm/backups/${a.id}`, `refs/git-tm/backups/${b.id}`].sort());
    const dir = path.join(fx.root, ".git", "git-tm");
    assert.deepEqual(readdirSync(dir), ["edits.json"], "no temporary files left behind");
    const log = JSON.parse(readFileSync(path.join(dir, "edits.json"), "utf8"));
    assert.deepEqual(log.map((e) => e.branch), ["feat", "feature/x"]);
  } finally {
    fx.cleanup();
  }
});

test("merges: replayed when rewording before them, refused for drop and side-branch commits", async () => {
  const fx = makeRepo();
  try {
    fx.git("checkout", "-q", "-b", "side", fx.B);
    const S = fx.commit("S: side work", { "s.txt": "s\n" });
    fx.git("checkout", "-q", "main");
    fx.git("merge", "-q", "--no-ff", "side", "-m", "Merge side");
    const repo = await openRepo(fx.root);
    const tipTree = tree(fx, "main");

    await applyEdit(repo, await planEdit(repo, { type: "reword", commit: fx.B, message: "B before merge" }));
    assert.equal(tree(fx, "main"), tipTree);
    assert.equal(fx.git("rev-parse", "main^2"), S, "the merged-in parent is kept");

    await assert.rejects(planEdit(repo, { type: "reword", commit: S, message: "x" }), /merged into main/);
    if (mergeTreeWorks) await assert.rejects(planEdit(repo, { type: "drop", commit: "main~1" }), /merge between/);
    await assert.rejects(planEdit(repo, { type: "squash", commit: "main" }), /Merge commits/);
  } finally {
    fx.cleanup();
  }
});

test("a detached HEAD needs an explicit branch, and unknown edits are rejected", async () => {
  const fx = makeRepo();
  try {
    fx.git("checkout", "-q", "--detach", fx.B);
    const repo = await openRepo(fx.root);
    await assert.rejects(planEdit(repo, { type: "reword", commit: fx.A, message: "x" }), /detached/);
    await assert.rejects(planEdit(repo, { type: "explode", commit: fx.A }), /Unknown edit/);
    await assert.rejects(planEdit(repo, { type: "reword", branch: "main", commit: "--upload-pack=evil", message: "x" }), /Invalid revision/);
    const plan = await planEdit(repo, { type: "reword", branch: "main", commit: fx.A, message: "A renamed" });
    await applyEdit(repo, plan);
    assert.equal(fx.git("log", "-1", "--format=%s", "main~2"), "A renamed");
    assert.equal(fx.git("rev-parse", "HEAD"), fx.B, "the detached HEAD stays where it was");
    assert.ok(!existsSync(path.join(fx.root, ".git", "MERGE_HEAD")));
  } finally {
    fx.cleanup();
  }
});

test("the current worktree is recognised even when its path is spelled through a symlink", async (t) => {
  const fx = makeRepo();
  try {
    const link = path.join(fx.dir, "repo-link");
    try {
      symlinkSync(fx.root, link, "dir");
    } catch {
      return t.skip("symlinks are not available here");
    }
    const repo = await openRepo(fx.root);
    repo.root = link; // as on macOS, where /tmp and /private/tmp name the same folder
    await applyEdit(repo, await planEdit(repo, { type: "reword", commit: fx.B, message: "B via symlink" }));
    assert.equal(fx.git("log", "-1", "--format=%s", "main~1"), "B via symlink");
  } finally {
    fx.cleanup();
  }
});

test("listBackups reports the current tip and undo state per branch, newest first", async () => {
  const fx = makeRepo();
  try {
    fx.git("branch", "feat", fx.C);
    const repo = await openRepo(fx.root);
    const e1 = await applyEdit(repo, await planEdit(repo, { type: "reword", commit: fx.B, message: "B one" }));
    const e2 = await applyEdit(repo, await planEdit(repo, { type: "reword", branch: "feat", commit: fx.B, message: "B on feat" }));
    const e3 = await applyEdit(repo, await planEdit(repo, { type: "reword", commit: "main~1", message: "B two" }));
    fx.git("update-ref", "refs/heads/feat", fx.A); // feat moves on after its edit

    const list = await listBackups(repo);
    assert.deepEqual(list.map((b) => b.id), [e3.id, e2.id, e1.id]);
    const mainTip = fx.git("rev-parse", "main");
    assert.deepEqual(list.map((b) => [b.branch, b.current, b.canUndo]), [
      ["main", mainTip, true],
      ["feat", fx.A, false],
      ["main", mainTip, false],
    ]);
  } finally {
    fx.cleanup();
  }
});

test("commits with an unreadable author line are never rewritten with someone else's name", async () => {
  const fx = makeRepo();
  try {
    // Write a commit whose author header git-tm can't parse, on top of C.
    const raw = fx.git("cat-file", "commit", fx.C).replace(/^author .*$/m, "author Broken Header");
    const broken = execFileSync("git", ["hash-object", "-t", "commit", "--literally", "-w", "--stdin"], { cwd: fx.root, input: raw + "\n" }).toString().trim();
    fx.git("branch", "odd", broken);
    const repo = await openRepo(fx.root);

    await assert.rejects(planEdit(repo, { type: "reword", branch: "odd", commit: broken, message: "x" }), (e) => e.status === 400 && /author line/.test(e.message));
    await assert.rejects(planEdit(repo, { type: "author", branch: "odd", commit: broken, author: { name: "A", email: "a@x" } }), /author line/);
    // Rewording an earlier commit would replay the broken one: refused too.
    await assert.rejects(planEdit(repo, { type: "reword", branch: "odd", commit: fx.B, message: "x" }), /author line/);
    assert.equal(fx.git("rev-parse", "odd"), broken);
  } finally {
    fx.cleanup();
  }
});

test("edits that change nothing are refused instead of rewriting every later commit", async () => {
  const fx = makeRepo();
  try {
    const repo = await openRepo(fx.root);
    const before = fx.git("rev-parse", "main");
    const same = { name: "Ada Lovelace", email: "ada@example.com" };
    await assert.rejects(planEdit(repo, { type: "author", commit: fx.A, author: same }), /Nothing to change/);
    await assert.rejects(planEdit(repo, { type: "author", commit: fx.A, author: { ...same, date: 1700000060 } }), /Nothing to change/);
    await assert.rejects(planEdit(repo, { type: "reword", commit: fx.B, message: "B: change two\n\n" }), /Nothing to change/);
    // Changing only the date is a real edit ("Change date" in the UI).
    const plan = await planEdit(repo, { type: "author", commit: fx.A, author: { ...same, date: 1600000000 } });
    assert.match(plan.summary, /Change the date of "A: add f"/);
    assert.equal(fx.git("rev-parse", "main"), before, "planning changes nothing");
  } finally {
    fx.cleanup();
  }
});

test("the edit log keeps the newest 200 entries and removes only the oldest backups", async () => {
  const fx = makeRepo();
  try {
    const repo = await openRepo(fx.root);
    const dir = path.join(fx.root, ".git", "git-tm");
    mkdirSync(dir, { recursive: true });
    // 200 earlier edits, each with its backup ref.
    const old = [];
    for (let i = 0; i < 200; i++) {
      const id = `1600000000${String(i).padStart(3, "0")}-a${String(i % 1000).padStart(3, "0")}`;
      fx.git("update-ref", `refs/git-tm/backups/${id}`, fx.A);
      old.push({ id, branch: "main", op: "reword", summary: "", oldTip: fx.A, newTip: fx.B, time: 1600000000 + i });
    }
    writeFileSync(path.join(dir, "edits.json"), JSON.stringify(old));
    const { id } = await applyEdit(repo, await planEdit(repo, { type: "reword", commit: fx.C, message: "C: renamed" }));

    const log = JSON.parse(readFileSync(path.join(dir, "edits.json"), "utf8"));
    assert.equal(log.length, 200);
    assert.equal(log[0].id, old[1].id, "the oldest entry was dropped");
    assert.equal(log.at(-1).id, id);
    const refs = fx.git("for-each-ref", "--format=%(refname:lstrip=3)", "refs/git-tm/backups/").split("\n");
    assert.ok(!refs.includes(old[0].id), "its backup ref was removed");
    assert.equal(refs.length, 200, "every logged entry keeps its backup");
    assert.deepEqual(new Set(refs), new Set(log.map((e) => e.id)));
  } finally {
    fx.cleanup();
  }
});

// ------------------------------------------------------------------ git actions

test("cherry-pick copies a commit onto the branch, keeps its author, and can be undone", { skip: !mergeTreeWorks && "needs git 2.40+" }, async () => {
  const fx = makeRepo();
  try {
    fx.git("switch", "-q", "-c", "feat", fx.A);
    const D = fx.commit("D: add h", { "h.txt": "h\n" });
    fx.git("switch", "-q", "main");
    const repo = await openRepo(fx.root);
    const before = fx.git("rev-parse", "main");

    await assert.rejects(planEdit(repo, { type: "cherry-pick", commit: fx.B }), /already on main/);
    const plan = await planEdit(repo, { type: "cherry-pick", commit: D });
    assert.equal(fx.git("rev-parse", "main"), before, "planning changes nothing");
    assert.equal(plan.added.length, 1);
    const res = await applyEdit(repo, plan);
    assert.equal(fx.git("rev-parse", "main~1"), before, "added on top, nothing rewritten");
    assert.equal(fx.git("show", "main:h.txt"), "h");
    assert.equal(readFileSync(path.join(fx.root, "h.txt"), "utf8"), "h\n", "the checked-out working tree follows");
    assert.match(fx.git("log", "-1", "--format=%B", "main"), new RegExp(`^D: add h\\n\\n\\(cherry picked from commit ${D}\\)$`));
    assert.equal(fx.git("log", "-1", "--format=%an <%ae> %at", "main"), fx.git("log", "-1", "--format=%an <%ae> %at", D), "original author and date");

    await assert.rejects(planEdit(repo, { type: "cherry-pick", commit: D }), /already on main/);
    await undoEdit(repo, res.id);
    assert.equal(fx.git("rev-parse", "main"), before);
  } finally {
    fx.cleanup();
  }
});

test("a conflicting cherry-pick changes nothing and names the files", { skip: !mergeTreeWorks && "needs git 2.40+" }, async () => {
  const fx = makeRepo();
  try {
    fx.git("switch", "-q", "-c", "feat", fx.A);
    const X = fx.commit("X: change two differently", { "f.txt": "one\nzwei\nthree\n" });
    fx.git("switch", "-q", "main");
    const repo = await openRepo(fx.root);
    const before = fx.git("rev-parse", "main");
    await assert.rejects(planEdit(repo, { type: "cherry-pick", commit: X }), (err) => err.status === 409 && err.conflicts?.includes("f.txt"));
    assert.equal(fx.git("rev-parse", "main"), before);
  } finally {
    fx.cleanup();
  }
});

test("create branch and tag: only new names, nothing moves, undo deletes and redo recreates", async () => {
  const fx = makeRepo();
  try {
    const repo = await openRepo(fx.root);
    const main = fx.git("rev-parse", "main");
    await assert.rejects(planEdit(repo, { type: "branch", commit: fx.B, name: "main" }), /already exists/);
    await assert.rejects(planEdit(repo, { type: "branch", commit: fx.B, name: "bad..name" }), /Invalid branch name/);
    await assert.rejects(planEdit(repo, { type: "branch", commit: fx.B, name: "  " }), /Give the new branch a name/);
    await assert.rejects(planEdit(repo, { type: "tag", commit: fx.B, name: "-x" }), /Invalid tag name/);

    const b = await applyEdit(repo, await planEdit(repo, { type: "branch", commit: fx.B, name: "topic/one" }));
    assert.equal(fx.git("rev-parse", "topic/one"), fx.B);
    const t = await applyEdit(repo, await planEdit(repo, { type: "tag", commit: fx.A, name: "v0.1" }));
    assert.equal(fx.git("rev-parse", "refs/tags/v0.1"), fx.A);
    assert.equal(fx.git("cat-file", "-t", "refs/tags/v0.1"), "commit", "a lightweight tag");
    assert.equal(fx.git("rev-parse", "main"), main, "nothing else moved");

    const list = await listBackups(repo);
    assert.deepEqual(list.slice(0, 2).map((e) => [e.op, e.kind, e.label, e.canUndo]), [["tag", "create", "tag v0.1", true], ["branch", "create", "topic/one", true]]);

    const u = await undoEdit(repo, t.id);
    assert.equal(fx.git("tag", "--list", "v0.1"), "", "the tag is gone");
    const redo = (await listBackups(repo)).find((e) => e.id === u.id);
    assert.equal(redo.kind, "delete");
    assert.equal(redo.canUndo, true);
    await undoEdit(repo, u.id);
    assert.equal(fx.git("rev-parse", "refs/tags/v0.1"), fx.A, "redo recreates it");

    // A branch that moved on, or is checked out, isn't deleted.
    fx.git("update-ref", "refs/heads/topic/one", fx.C);
    await assert.rejects(undoEdit(repo, b.id), /has moved or is gone/);
    fx.git("update-ref", "refs/heads/topic/one", fx.B);
    fx.git("switch", "-q", "topic/one");
    assert.equal((await listBackups(repo)).find((e) => e.id === b.id).canUndo, false);
    await assert.rejects(undoEdit(repo, b.id), /is checked out/);
    fx.git("switch", "-q", "main");
    await undoEdit(repo, b.id);
    assert.equal(fx.git("branch", "--list", "topic/one"), "");
    await assert.rejects(undoEdit(repo, b.id, { newBranch: "x" }), /Only history edits/);
  } finally {
    fx.cleanup();
  }
});

test("checkout switches to a branch or a detached commit, refuses uncommitted work, and can be undone", async () => {
  const fx = makeRepo();
  try {
    fx.git("branch", "other", fx.B);
    const repo = await openRepo(fx.root);
    await assert.rejects(planEdit(repo, { type: "checkout", branch: "main" }), /already on main/);
    await assert.rejects(planEdit(repo, { type: "checkout", branch: "nope" }), /No local branch/);

    const toBranch = await planEdit(repo, { type: "checkout", branch: "other" });
    assert.deepEqual(toBranch.from, { branch: "main", sha: fx.C });
    const r1 = await applyEdit(repo, toBranch);
    assert.equal(fx.git("symbolic-ref", "--short", "HEAD"), "other");
    assert.equal(readFileSync(path.join(fx.root, "f.txt"), "utf8"), "one\nTWO\nthree\n");
    await undoEdit(repo, r1.id);
    assert.equal(fx.git("symbolic-ref", "--short", "HEAD"), "main");

    const detach = await planEdit(repo, { type: "checkout", commit: fx.A });
    assert.match(detach.warnings.join(" "), /detached HEAD/);
    const r2 = await applyEdit(repo, detach);
    assert.equal(fx.git("rev-parse", "HEAD"), fx.A);
    assert.equal(spawnStatus(fx, ["symbolic-ref", "-q", "HEAD"]), 1, "detached");

    // Uncommitted changes to tracked files: refused, before and at apply time.
    writeFileSync(path.join(fx.root, "f.txt"), "edited\n");
    await assert.rejects(planEdit(repo, { type: "checkout", branch: "other" }), /uncommitted changes/);
    assert.equal((await listBackups(repo)).find((e) => e.id === r2.id).canUndo, true);
    await assert.rejects(undoEdit(repo, r2.id), /uncommitted changes/);
    fx.git("checkout", "--", "f.txt");
    await undoEdit(repo, r2.id);
    assert.equal(fx.git("symbolic-ref", "--short", "HEAD"), "main");

    // HEAD moved between preview and apply.
    const stale = await planEdit(repo, { type: "checkout", branch: "other" });
    fx.git("switch", "-q", "--detach", fx.B);
    await assert.rejects(applyEdit(repo, stale), /HEAD moved/);
  } finally {
    fx.cleanup();
  }
});

function spawnStatus(fx, args) {
  try {
    fx.git(...args);
    return 0;
  } catch (e) {
    return e.status;
  }
}
