// History editing for edit mode (`git tm --edit`).
//
// This is the only module in git-tm that changes refs or the working tree. Everything else
// is read-only. The rules, in order:
//   1. Plan without side effects: new commits are built with plumbing (commit-tree,
//      merge-tree --write-tree), so a preview only writes unreachable objects.
//   2. Apply with compare-and-swap: the branch must still be where the plan found it.
//   3. Back up first: the old tip is kept under refs/git-tm/backups/<id> and logged, so every
//      edit can be undone.
//   4. All or nothing: any conflict aborts before a ref moves.

import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { git, checkRev, GitError } from "./git.js";
import { canonicalPath, samePath } from "./paths.js";

export const EDIT_OPS = ["reword", "author", "squash", "drop", "revert", "cherry-pick", "branch", "tag", "checkout"];

/** Operations whose result has the same final tree, so the index and working tree never change. */
const TREE_PRESERVING = new Set(["reword", "author", "squash"]);
/** Operations that add a commit on top instead of rewriting, so pushed history is never changed. */
const ADDING = new Set(["revert", "cherry-pick"]);
/** Operations that create a new ref instead of moving one. */
const CREATING = new Set(["branch", "tag"]);
const MAX_REPLAY = 2000;
const MAX_MESSAGE = 32 * 1024;
const MAX_LOG = 200;
const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const ID = /^\d{13}-[0-9a-f]{4}$/;
const BACKUP_PREFIX = "refs/git-tm/backups/";

const run = (repo, args, opts) => git(repo.root, args, opts);
const tryRun = (repo, args, opts) => run(repo, args, opts).catch(() => null);

const fail = (message, status = 400) => {
  throw new GitError(message, status);
};

// ------------------------------------------------------------------ inputs

function checkBranchName(name) {
  if (typeof name !== "string" || !name || name.length > 255 || name.startsWith("-") || /[\s\x00-\x1f\x7f~^:?*[\\]|\.\.|@\{/.test(name)) {
    fail(`Invalid branch name: ${String(name).slice(0, 80)}`);
  }
  return name;
}

function checkMessage(message) {
  if (typeof message !== "string" || !message.trim()) fail("The commit message can't be empty");
  if (message.length > MAX_MESSAGE) fail("The commit message is too long");
  if (message.includes("\0")) fail("The commit message contains a NUL character");
  return message.replace(/\r\n/g, "\n").replace(/\s+$/, "") + "\n";
}

/** Name and email go into a commit header, so they must stay on one line and avoid <>. */
function checkIdentityPart(value, what) {
  if (typeof value !== "string" || !value.trim()) fail(`The author ${what} can't be empty`);
  if (value.length > 256 || /[<>\x00-\x1f\x7f]/.test(value)) fail(`The author ${what} contains characters that aren't allowed`);
  return value.trim();
}

// ------------------------------------------------------------------ git helpers

/** Parse a raw commit object. Headers are read as text; the message is everything after the first blank line. */
async function readCommit(repo, sha) {
  const raw = await run(repo, ["cat-file", "commit", sha]);
  const split = raw.indexOf("\n\n");
  const head = split === -1 ? raw : raw.slice(0, split);
  const message = split === -1 ? "" : raw.slice(split + 2);
  const c = { hash: sha, tree: null, parents: [], author: null, signed: false, message };
  for (const line of head.split("\n")) {
    if (line.startsWith("tree ")) c.tree = line.slice(5);
    else if (line.startsWith("parent ")) c.parents.push(line.slice(7));
    else if (line.startsWith("author ")) c.author = parseIdent(line.slice(7));
    else if (line.startsWith("gpgsig") || line.startsWith("gpgsig-sha256")) c.signed = true;
  }
  c.subject = message.split("\n")[0] || "";
  return c;
}

function requireAuthor(c) {
  if (!c.author) fail(`Commit ${c.hash.slice(0, 7)} has an author line git-tm can't read, so it can't be rewritten safely.`);
}

function parseIdent(s) {
  const m = s.match(/^(.*) <([^>]*)> (\d+) ([+-]\d{4})$/);
  return m ? { name: m[1], email: m[2], date: `${m[3]} ${m[4]}`, time: Number(m[3]), tz: m[4] } : null;
}

/** Write a commit object. Committer identity comes from the user's git config; signing is skipped so the server never waits for a prompt. */
async function commitTree(repo, { tree, parents, message, author }) {
  const args = ["commit-tree", "--no-gpg-sign", tree];
  for (const p of parents) args.push("-p", p);
  args.push("-F", "-");
  const env = author ? { GIT_AUTHOR_NAME: author.name, GIT_AUTHOR_EMAIL: author.email, GIT_AUTHOR_DATE: author.date } : undefined;
  try {
    return (await run(repo, args, { input: message, env })).trim();
  } catch (e) {
    if (/identity|email address|user\.name|user\.email/i.test(e.message)) {
      fail("Git doesn't know who you are. Set user.name and user.email (git config --global user.name \"Your Name\"), then try again.");
    }
    throw e;
  }
}

/** Three-way merge without touching the working tree. Resolves with a tree id, or throws 409 listing conflicted files. */
async function mergeTree(repo, base, ours, theirs, what) {
  const res = await run(repo, ["merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", "--merge-base", base, ours, theirs], {
    allowExit: [1],
  });
  const parts = res.stdout.split("\0").filter(Boolean);
  if (res.code === 1) {
    const files = [...new Set(parts.slice(1))];
    const err = new GitError(`${what} would conflict in ${files.length === 1 ? files[0] : `${files.length} files`}. Nothing was changed.`, 409);
    err.conflicts = files;
    throw err;
  }
  return parts[0];
}

async function gitVersionAtLeast(repo, major, minor) {
  repo._gitVersion ??= (await run(repo, ["version"])).match(/(\d+)\.(\d+)/);
  const m = repo._gitVersion;
  return Boolean(m) && (Number(m[1]) > major || (Number(m[1]) === major && Number(m[2]) >= minor));
}

async function requireMergeTree(repo, op) {
  if (!(await gitVersionAtLeast(repo, 2, 40))) {
    const v = (await run(repo, ["version"])).trim().replace(/^git version /, "");
    fail(`${op} needs Git 2.40 or newer (you have ${v}).`);
  }
}

async function commonDir(repo) {
  if (!repo._commonDir) {
    const out = (await run(repo, ["rev-parse", "--git-common-dir"])).trim();
    repo._commonDir = path.resolve(repo.root, out);
  }
  return repo._commonDir;
}

/** Refuse while git is in the middle of something; editing then would corrupt that operation. */
async function assertIdle(repo) {
  const markers = ["rebase-merge", "rebase-apply", "MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "BISECT_LOG"];
  const busy = markers.find((m) => existsSync(path.join(repo.gitDir, m)));
  if (busy) {
    const what = { "rebase-merge": "a rebase", "rebase-apply": "a rebase", MERGE_HEAD: "a merge", CHERRY_PICK_HEAD: "a cherry-pick", REVERT_HEAD: "a revert", BISECT_LOG: "a bisect" }[busy];
    fail(`Git is in the middle of ${what}. Finish or abort it first.`, 409);
  }
}

async function currentBranch(repo) {
  const out = await tryRun(repo, ["symbolic-ref", "--quiet", "HEAD"]);
  return out && out.trim().startsWith("refs/heads/") ? out.trim().slice(11) : null;
}

async function branchTip(repo, branch) {
  const out = await tryRun(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`]);
  return out ? out.trim() : null;
}

/** Branches checked out in other worktrees can't be moved without breaking those worktrees. */
async function checkedOutElsewhere(repo, branch) {
  const out = await tryRun(repo, ["worktree", "list", "--porcelain", "-z"]);
  if (!out) return false;
  // Compare canonical paths: the same folder can be spelled differently (macOS /tmp vs
  // /private/tmp, Windows c:\ vs C:\), and a mismatch would block edits on this worktree.
  const root = await canonicalPath(repo.root);
  let wtPath = null;
  for (const line of out.split("\0")) {
    if (line.startsWith("worktree ")) wtPath = line.slice(9);
    else if (line === `branch refs/heads/${branch}` && wtPath) {
      const other = await canonicalPath(wtPath);
      if (!samePath(other, root)) return other;
    }
  }
  return false;
}

// ------------------------------------------------------------------ planning

/**
 * Work out an edit without changing anything.
 * op: { type, commit, branch?, message?, author?: { name?, email?, date? } }
 *   For "author", a missing name or email keeps the commit's own (so a date-only change, or a UI
 *   that hides emails, never has to send the address).
 *   date is Unix seconds; the original time zone offset is kept.
 */
/** Where a ref points, or null if it doesn't exist. */
async function refTip(repo, ref) {
  const out = await tryRun(repo, ["rev-parse", "--verify", "--quiet", ref]);
  return out ? out.trim() : null;
}

/** HEAD as { branch, sha }: branch is null when detached. */
async function headState(repo) {
  const [branch, sha] = await Promise.all([currentBranch(repo), tryRun(repo, ["rev-parse", "--verify", "--quiet", "HEAD"])]);
  return { branch: branch || null, sha: sha ? sha.trim() : null };
}

/** True when tracked files have staged or unstaged changes (untracked files don't count: git refuses to overwrite them). */
async function hasTrackedChanges(repo) {
  const out = await run(repo, ["status", "--porcelain=v1", "--untracked-files=no", "-z"]);
  return out.length > 0;
}

/** A new branch or tag name, checked the way git checks it. */
async function checkNewRefName(repo, kind, name) {
  if (typeof name !== "string" || !name.trim()) fail(`Give the new ${kind} a name`);
  name = name.trim();
  if (name.length > 255 || name.startsWith("-")) fail(`Invalid ${kind} name: ${name.slice(0, 80)}`);
  const args = kind === "branch" ? ["check-ref-format", "--branch", name] : ["check-ref-format", `refs/tags/${name}`];
  try {
    await run(repo, args);
  } catch {
    fail(`Invalid ${kind} name: ${name.slice(0, 80)}`);
  }
  return name;
}

/** Plan creating a branch or a (lightweight) tag at a commit. Nothing existing moves. */
async function planCreateRef(repo, op, kind) {
  const target = await repo.resolve(checkRev(String(op.commit ?? "")));
  if (!SHA.test(target)) fail("Pick a commit");
  const name = await checkNewRefName(repo, kind, op.name);
  const ref = `refs/${kind === "branch" ? "heads" : "tags"}/${name}`;
  if (await refTip(repo, ref)) fail(`A ${kind} named ${name} already exists`, 409);
  const tc = await readCommit(repo, target);
  return {
    type: kind,
    name,
    branch: kind === "branch" ? name : null,
    ref,
    oldTip: null,
    newTip: target,
    target,
    targetSubject: tc.subject,
    rewritten: [],
    added: [],
    treePreserving: true,
    pushed: [],
    otherRefs: { branches: [], tags: [] },
    signed: 0,
    warnings: [],
    checkedOut: false,
    summary: `Create ${kind} ${name} at "${tc.subject}". Nothing else changes.`,
  };
}

/**
 * Plan switching the working tree to a local branch (op.branch) or to a commit with a detached HEAD.
 * Refused while tracked files have changes, so switching can never carry or lose uncommitted work.
 */
async function planCheckout(repo, op) {
  if (repo.bare) fail("Bare repositories have no working tree to switch.");
  const from = await headState(repo);
  let to;
  if (op.branch) {
    const branch = checkBranchName(op.branch);
    const sha = await branchTip(repo, branch);
    if (!sha) fail(`No local branch named ${branch}`, 404);
    if (from.branch === branch) fail(`You're already on ${branch}.`);
    const elsewhere = await checkedOutElsewhere(repo, branch);
    if (elsewhere) fail(`${branch} is checked out in another worktree (${elsewhere}).`, 409);
    to = { branch, sha };
  } else {
    const sha = await repo.resolve(checkRev(String(op.commit ?? "")));
    if (!SHA.test(sha)) fail("Pick a commit");
    if (!from.branch && from.sha === sha) fail("You're already on this commit.");
    to = { branch: null, sha };
  }
  if (await hasTrackedChanges(repo)) fail("You have uncommitted changes. Commit or stash them first, so switching can't lose them.", 409);
  const tc = await readCommit(repo, to.sha);
  const warnings = [];
  if (!to.branch) warnings.push("You'll be on a detached HEAD: new commits won't be on any branch until you create one.");
  if (!from.branch && from.sha) {
    const kept = await repo.containedIn(from.sha);
    if (!kept.branches.length && !kept.tags.length && !kept.remotes.length) {
      warnings.push("The commit you're on now isn't on any branch or tag. git-tm keeps a backup of it, so it isn't lost.");
    }
  }
  return {
    type: "checkout",
    branch: to.branch,
    ref: "HEAD",
    from,
    to,
    oldTip: from.sha,
    newTip: to.sha,
    target: to.sha,
    targetSubject: tc.subject,
    rewritten: [],
    added: [],
    treePreserving: false,
    pushed: [],
    otherRefs: { branches: [], tags: [] },
    signed: 0,
    warnings,
    checkedOut: true,
    summary: to.branch ? `Switch to ${to.branch}.` : `Check out "${tc.subject}" with a detached HEAD.`,
  };
}

export async function planEdit(repo, op = {}) {
  const type = op.type;
  if (!EDIT_OPS.includes(type)) fail(`Unknown edit: ${String(type).slice(0, 40)}`);
  await assertIdle(repo);
  if (CREATING.has(type)) return planCreateRef(repo, op, type);
  if (type === "checkout") return planCheckout(repo, op);

  const branch = op.branch ? checkBranchName(op.branch) : await currentBranch(repo);
  if (!branch) fail("HEAD is detached. Pick a branch to edit.");
  const ref = `refs/heads/${branch}`;
  const oldTip = await branchTip(repo, branch);
  if (!oldTip) fail(`No local branch named ${branch}`, 404);

  const target = await repo.resolve(checkRev(String(op.commit ?? "")));
  if (!SHA.test(target)) fail("Pick a commit to edit");
  const onBranch = await run(repo, ["merge-base", "--is-ancestor", target, oldTip], { allowExit: [1] });
  if (type === "cherry-pick") {
    if (onBranch.code === 0) fail(`That commit is already on ${branch}.`);
  } else if (onBranch.code !== 0) fail(`That commit isn't on ${branch}.`);

  const tc = await readCommit(repo, target);
  const plan = {
    type,
    branch,
    ref,
    oldTip,
    newTip: null,
    target,
    targetSubject: tc.subject,
    rewritten: [],
    added: [],
    treePreserving: TREE_PRESERVING.has(type),
    pushed: [],
    otherRefs: { branches: [], tags: [] },
    signed: 0,
    warnings: [],
    checkedOut: !repo.bare && (await currentBranch(repo)) === branch,
  };

  if (type === "cherry-pick") {
    await requireMergeTree(repo, "Cherry-pick");
    if (tc.parents.length !== 1) fail(tc.parents.length ? "Merge commits can't be cherry-picked here yet." : "The first commit can't be cherry-picked.");
    requireAuthor(tc);
    const tipCommit = await readCommit(repo, oldTip);
    // Apply the commit's own change (parent -> commit) on top of the branch tip.
    const tree = await mergeTree(repo, tc.parents[0], oldTip, target, "Cherry-picking this commit");
    if (tree === tipCommit.tree) fail(`Nothing to cherry-pick: those changes are already on ${branch}.`);
    // Like `git cherry-pick -x`: keep the author and message, and record where the commit came from.
    const message = checkMessage(`${tc.message.replace(/\s+$/, "")}\n\n(cherry picked from commit ${target})`);
    plan.newTip = await commitTree(repo, { tree, parents: [oldTip], message, author: tc.author });
    plan.added.push({ new: plan.newTip, subject: tc.subject });
    plan.summary = `Copy "${tc.subject}" onto ${branch} as a new commit. No history is rewritten.`;
    return plan;
  }

  if (type === "revert") {
    await requireMergeTree(repo, "Revert");
    if (tc.parents.length !== 1) fail(tc.parents.length ? "Merge commits can't be reverted here yet." : "The first commit can't be reverted.");
    const tipCommit = await readCommit(repo, oldTip);
    const tree = await mergeTree(repo, target, oldTip, tc.parents[0], "Reverting this commit");
    if (tree === tipCommit.tree) fail("Nothing to revert: those changes are already undone on this branch.");
    const message = checkMessage(op.message || `Revert "${tc.subject}"\n\nThis reverts commit ${target}.`);
    plan.newTip = await commitTree(repo, { tree, parents: [oldTip], message });
    plan.added.push({ new: plan.newTip, subject: message.split("\n")[0] });
    plan.summary = `Add a commit on ${branch} that undoes "${tc.subject}". No history is rewritten.`;
    return plan;
  }

  // Rewrites: the commit must be on the branch's first-parent line so we can replay what follows it.
  const descendants = (await run(repo, ["rev-list", "--first-parent", "--reverse", `--max-count=${MAX_REPLAY + 1}`, `${target}..${oldTip}`]))
    .split("\n")
    .filter(Boolean);
  if (descendants.length > MAX_REPLAY) fail(`That commit is more than ${MAX_REPLAY} commits back; edit something more recent.`);
  const descCommits = [];
  for (const d of descendants) descCommits.push(await readCommit(repo, d));
  if (descCommits.length && descCommits[0].parents[0] !== target) {
    fail(`That commit is on a branch that was merged into ${branch}. Edit that branch instead.`);
  }
  // Every rewritten commit keeps its author. Without a readable author line, commit-tree would
  // silently use the current user instead, so refuse. (A dropped commit isn't rewritten.)
  if (type !== "drop") requireAuthor(tc);
  for (const d of descCommits) requireAuthor(d);

  let start; // the first new commit, which replaces the target (or its parent, for squash)
  let replaced = [tc]; // old commits that the new start commit stands in for
  let replay = descCommits;

  if (type === "reword") {
    const message = checkMessage(op.message);
    // A no-op rewrite would still give this commit and every later one new hashes (and a backup).
    if (message.replace(/\s+$/, "") === tc.message.replace(/\s+$/, "")) fail("Nothing to change: the message is the same.");
    start = await commitTree(repo, { tree: tc.tree, parents: tc.parents, message, author: tc.author });
    plan.summary = `Reword "${tc.subject}" on ${branch}.`;
  } else if (type === "author") {
    const a = op.author || {};
    const name = a.name === undefined ? tc.author.name : checkIdentityPart(a.name, "name");
    const email = a.email === undefined ? tc.author.email : checkIdentityPart(a.email, "email");
    let date = tc.author.date;
    if (a.date !== undefined && a.date !== null && a.date !== "") {
      const secs = Number(a.date);
      if (!Number.isInteger(secs) || secs < 0 || secs > 253402300799) fail("Invalid author date");
      date = `${secs} ${tc.author.tz}`;
    }
    const sameAuthor = name === tc.author.name && email === tc.author.email;
    if (sameAuthor && date === tc.author.date) fail("Nothing to change: the author and date are the same.");
    start = await commitTree(repo, { tree: tc.tree, parents: tc.parents, message: tc.message, author: { name, email, date } });
    plan.summary = sameAuthor
      ? `Change the date of "${tc.subject}" on ${branch}.`
      : `Change the author of "${tc.subject}" on ${branch} to ${name} <${email}>.`;
  } else if (type === "squash") {
    if (tc.parents.length === 0) fail("The first commit has no parent to squash into.");
    if (tc.parents.length > 1) fail("Merge commits can't be squashed.");
    const pc = await readCommit(repo, tc.parents[0]);
    if (pc.parents.length > 1) fail("Can't squash into a merge commit.");
    requireAuthor(pc);
    const message = checkMessage(op.message || `${pc.message.replace(/\s+$/, "")}\n\n${tc.message}`);
    start = await commitTree(repo, { tree: tc.tree, parents: pc.parents, message, author: pc.author });
    replaced = [pc, tc];
    plan.summary = `Squash "${tc.subject}" into "${pc.subject}" on ${branch}.`;
  } else if (type === "drop") {
    await requireMergeTree(repo, "Dropping a commit");
    if (tc.parents.length === 0) fail("The first commit can't be dropped.");
    if (tc.parents.length > 1) fail("Merge commits can't be dropped here yet.");
    if (descCommits.some((d) => d.parents.length > 1)) fail(`There's a merge between this commit and the tip of ${branch}, so it can't be dropped yet.`);
    let parent = tc.parents[0];
    for (const d of descCommits) {
      const tree = await mergeTree(repo, d.parents[0], parent, d.hash, `Dropping "${tc.subject}"`);
      const next = await commitTree(repo, { tree, parents: [parent], message: d.message, author: d.author });
      plan.rewritten.push({ old: d.hash, new: next, subject: d.subject });
      parent = next;
    }
    plan.rewritten.unshift({ old: target, new: null, subject: tc.subject });
    plan.newTip = parent;
    replay = [];
    plan.summary = `Drop "${tc.subject}" from ${branch}.`;
  }

  if (type !== "drop") {
    for (const r of replaced) plan.rewritten.push({ old: r.hash, new: start, subject: r.subject });
    let prev = start;
    for (const d of replay) {
      prev = await commitTree(repo, { tree: d.tree, parents: [prev, ...d.parents.slice(1)], message: d.message, author: d.author });
      plan.rewritten.push({ old: d.hash, new: prev, subject: d.subject });
    }
    plan.newTip = prev;
  }

  // Warnings: who else still sees the old timeline.
  const oldest = replaced[0].hash;
  const contains = await repo.containedIn(oldest);
  plan.pushed = contains.remotes;
  plan.otherRefs = { branches: contains.branches.filter((b) => b !== branch), tags: contains.tags };
  plan.signed = [...replaced, ...descCommits].filter((c) => c.signed).length;
  const changed = plan.rewritten.length;
  plan.warnings.push(`This creates a branched timeline: ${changed} ${changed === 1 ? "commit gets a new ID" : "commits get new IDs"}.`);
  if (plan.pushed.length) {
    plan.warnings.push(`Paradox: these commits are already on ${plan.pushed.join(", ")}. Changing them means a force-push, and anyone who pulled them will have a different history.`);
  }
  if (plan.otherRefs.branches.length || plan.otherRefs.tags.length) {
    plan.warnings.push(`Still on the old timeline afterwards: ${[...plan.otherRefs.branches, ...plan.otherRefs.tags.map((t) => `tag ${t}`)].join(", ")}.`);
  }
  if (plan.signed) plan.warnings.push(`${plan.signed} signed ${plan.signed === 1 ? "commit loses its signature" : "commits lose their signatures"}.`);
  return plan;
}

// ------------------------------------------------------------------ applying

function checkPlan(plan) {
  if (!plan || !EDIT_OPS.includes(plan.type)) fail("Invalid edit plan");
  if (CREATING.has(plan.type)) {
    if (!SHA.test(plan.newTip) || plan.ref !== `refs/${plan.type === "branch" ? "heads" : "tags"}/${plan.name}`) fail("Invalid edit plan");
    return;
  }
  if (plan.type === "checkout") {
    if (!plan.to || !SHA.test(plan.to.sha) || (plan.to.branch !== null && checkBranchName(plan.to.branch) !== plan.to.branch)) fail("Invalid edit plan");
    return;
  }
  checkBranchName(plan.branch);
  if (plan.ref !== `refs/heads/${plan.branch}`) fail("Invalid edit plan");
  if (!SHA.test(plan.oldTip) || !SHA.test(plan.newTip)) fail("Invalid edit plan");
}

/** Move a branch from oldTip to newTip using the safest method for its situation. */
async function moveBranch(repo, { branch, oldTip, newTip, treePreserving, label }) {
  const ref = `refs/heads/${branch}`;
  const elsewhere = await checkedOutElsewhere(repo, branch);
  if (elsewhere) fail(`${branch} is checked out in another worktree (${elsewhere}). Switch that worktree away first.`, 409);
  const checkedOut = !repo.bare && (await currentBranch(repo)) === branch;

  if (treePreserving || !checkedOut) {
    // Atomic compare-and-swap; with an unchanged tree the index and working tree stay exactly as they are.
    try {
      await run(repo, ["update-ref", "-m", label, ref, newTip, oldTip]);
    } catch {
      fail(`${branch} changed since this edit was previewed. Preview it again.`, 409);
    }
    return;
  }

  // The tree changes on the checked-out branch, so the working tree has to follow.
  // reset --keep resets the index, which would silently unstage changes: refuse instead.
  const staged = await run(repo, ["diff", "--cached", "--quiet"], { allowExit: [1] });
  if (staged.code === 1) fail("You have staged changes. Commit, stash or unstage them first, so this edit can't lose them.", 409);
  if ((await branchTip(repo, branch)) !== oldTip) fail(`${branch} changed since this edit was previewed. Preview it again.`, 409);
  try {
    await run(repo, ["reset", "--keep", newTip], { env: { GIT_REFLOG_ACTION: label } });
  } catch (e) {
    fail(`Your uncommitted changes touch the same files, so the working tree can't be updated safely: ${e.message}`, 409);
  }
}

async function logPath(repo) {
  return path.join(await commonDir(repo), "git-tm", "edits.json");
}

async function readLog(repo) {
  try {
    const data = JSON.parse(await readFile(await logPath(repo), "utf8"));
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

/** Replace the log in one step, so a crash never leaves a half-written file. */
async function writeLog(repo, entries) {
  const file = await logPath(repo);
  await mkdir(path.dirname(file), { recursive: true });
  const kept = entries.slice(-MAX_LOG);
  const evicted = entries.length > MAX_LOG ? entries.slice(0, entries.length - MAX_LOG) : [];
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    await writeFile(tmp, JSON.stringify(kept, null, 2) + "\n");
    await rename(tmp, file);
  } catch (e) {
    await unlink(tmp).catch(() => {});
    throw e;
  }
  for (const e of evicted) {
    if (e?.id) await removeBackup(repo, e.id);
  }
}

const newId = () => `${Date.now()}-${randomBytes(2).toString("hex")}`;

async function createBackup(repo, id, oldTip) {
  await run(repo, ["update-ref", `${BACKUP_PREFIX}${id}`, oldTip, ""]);
}

async function removeBackup(repo, id) {
  await tryRun(repo, ["update-ref", "-d", `${BACKUP_PREFIX}${id}`]);
}

/** Apply a plan from planEdit(). Returns { id, branch, oldTip, newTip }. */
/** Switch HEAD to { branch } or a detached { sha }; refuses while tracked files have changes. */
async function switchTo(repo, to, label) {
  if (await hasTrackedChanges(repo)) fail("You have uncommitted changes. Commit or stash them first, so switching can't lose them.", 409);
  const args = to.branch ? ["switch", "--no-guess", to.branch] : ["switch", "--detach", to.sha];
  try {
    await run(repo, args, { env: { GIT_REFLOG_ACTION: label } });
  } catch (e) {
    fail(`Couldn't switch: ${e.message}`, 409);
  }
}

const sameHead = (a, b) => (a.branch || null) === (b.branch || null) && a.sha === b.sha;
const refLabel = (plan) => (plan.type === "tag" ? `tag ${plan.name}` : plan.name);

export async function applyEdit(repo, plan, { allowPushed = false } = {}) {
  checkPlan(plan);
  await assertIdle(repo);
  const time = Math.floor(Date.now() / 1000);

  if (CREATING.has(plan.type)) {
    const id = newId();
    // The backup keeps the uniform "every logged edit has its backup" rule (and the commit alive).
    await createBackup(repo, id, plan.newTip);
    try {
      await run(repo, ["update-ref", "-m", `git-tm: create ${plan.type} (backup ${id})`, plan.ref, plan.newTip, ""]);
    } catch {
      await removeBackup(repo, id);
      fail(`A ${plan.type} named ${plan.name} already exists`, 409);
    }
    const entry = { id, kind: "create", ref: plan.ref, branch: plan.branch, label: refLabel(plan), op: plan.type, summary: plan.summary, oldTip: null, newTip: plan.newTip, time };
    await writeLog(repo, [...(await readLog(repo)), entry]);
    return { id, branch: plan.branch, ref: plan.ref, oldTip: null, newTip: plan.newTip };
  }

  if (plan.type === "checkout") {
    if (!sameHead(await headState(repo), plan.from)) fail("HEAD moved since this was previewed. Preview it again.", 409);
    const id = newId();
    if (plan.from.sha) await createBackup(repo, id, plan.from.sha);
    try {
      await switchTo(repo, plan.to, `git-tm: checkout (backup ${id})`);
    } catch (e) {
      await removeBackup(repo, id);
      throw e;
    }
    const entry = {
      id,
      kind: "checkout",
      branch: plan.to.branch,
      label: plan.to.branch || plan.to.sha.slice(0, 7),
      op: "checkout",
      summary: plan.summary,
      from: plan.from,
      to: plan.to,
      oldTip: plan.from.sha,
      newTip: plan.to.sha,
      time,
    };
    await writeLog(repo, [...(await readLog(repo)), entry]);
    return { id, branch: plan.to.branch, oldTip: plan.from.sha, newTip: plan.to.sha };
  }

  const rewriting = !ADDING.has(plan.type);
  if (rewriting && plan.pushed?.length && !allowPushed) {
    fail("These commits are already on a remote. Confirm that you want to rewrite shared history.", 409);
  }
  if ((await branchTip(repo, plan.branch)) !== plan.oldTip) fail(`${plan.branch} changed since this edit was previewed. Preview it again.`, 409);

  const id = newId();
  await createBackup(repo, id, plan.oldTip);
  try {
    await moveBranch(repo, {
      branch: plan.branch,
      oldTip: plan.oldTip,
      newTip: plan.newTip,
      treePreserving: TREE_PRESERVING.has(plan.type),
      label: `git-tm: ${plan.type} (backup ${id})`,
    });
  } catch (e) {
    await removeBackup(repo, id);
    throw e;
  }
  const entry = { id, kind: "move", branch: plan.branch, op: plan.type, summary: plan.summary || "", oldTip: plan.oldTip, newTip: plan.newTip, time };
  await writeLog(repo, [...(await readLog(repo)), entry]);
  return { id, branch: plan.branch, oldTip: plan.oldTip, newTip: plan.newTip };
}

/** Edits git-tm made, newest first, with whether each can still be undone in place. */
export async function listBackups(repo) {
  const refs = await tryRun(repo, ["for-each-ref", "--format=%(refname)%00%(objectname)", BACKUP_PREFIX]);
  const present = new Map();
  for (const line of (refs || "").split("\n")) {
    const [name, oid] = line.split("\0");
    if (name) present.set(name.slice(BACKUP_PREFIX.length), oid);
  }
  // One lookup per branch, not per log entry (the log holds up to MAX_LOG entries).
  const tips = new Map();
  const tipOf = async (branch) => {
    if (!tips.has(branch)) tips.set(branch, await branchTip(repo, branch));
    return tips.get(branch);
  };
  const head = await headState(repo);
  const out = [];
  for (const e of (await readLog(repo)).reverse()) {
    const kind = e.kind || "move";
    // Every entry keeps a backup of the commit it protects: the old tip, or the new ref's target.
    if (present.get(e.id) !== (e.oldTip ?? e.newTip)) continue;
    let current;
    let canUndo;
    if (kind === "create") {
      current = await refTip(repo, e.ref);
      canUndo = current === e.newTip && !(e.ref === `refs/heads/${head.branch}`);
    } else if (kind === "delete") {
      current = await refTip(repo, e.ref);
      canUndo = current === null;
    } else if (kind === "checkout") {
      current = head.sha;
      canUndo = Boolean(e.to) && sameHead(head, e.to);
    } else {
      current = await tipOf(e.branch);
      canUndo = current === e.newTip;
    }
    out.push({ ...e, kind, current, canUndo });
  }
  return out;
}

/**
 * Undo an edit. By default the branch moves back to where it was before the edit (and that undo
 * is itself logged, so it can be undone too). With `newBranch`, the old timeline is restored as a
 * new branch instead, which also works when the original branch has moved on since.
 */
export async function undoEdit(repo, id, { newBranch } = {}) {
  if (typeof id !== "string" || !ID.test(id)) fail("Invalid backup id");
  await assertIdle(repo);
  const entry = (await readLog(repo)).find((e) => e.id === id);
  if (!entry) fail("No such edit", 404);
  const kind = entry.kind || "move";
  const backup = await tryRun(repo, ["rev-parse", "--verify", "--quiet", `${BACKUP_PREFIX}${id}^{commit}`]);
  if (!backup || backup.trim() !== (entry.oldTip ?? entry.newTip)) fail("The backup for this edit is gone", 404);
  const restoring = newBranch !== undefined && newBranch !== null && newBranch !== "";
  if (restoring && kind !== "move") fail("Only history edits can be restored as a new branch.");
  const time = Math.floor(Date.now() / 1000);

  if (kind === "create" || kind === "delete") {
    // Undo a created ref by deleting it, or redo it by creating it again: both only if nothing changed since.
    const current = await refTip(repo, entry.ref);
    const undoId = newId();
    if (kind === "create") {
      if (current !== entry.newTip) fail(`${entry.label} has moved or is gone, so it isn't deleted.`, 409);
      if (entry.ref.startsWith("refs/heads/")) {
        const name = entry.ref.slice(11);
        if ((await currentBranch(repo)) === name) fail(`${name} is checked out. Switch to another branch first.`, 409);
        const elsewhere = await checkedOutElsewhere(repo, name);
        if (elsewhere) fail(`${name} is checked out in another worktree (${elsewhere}).`, 409);
      }
      await createBackup(repo, undoId, entry.newTip);
      try {
        await run(repo, ["update-ref", "-m", `git-tm: undo ${id} (backup ${undoId})`, "-d", entry.ref, entry.newTip]);
      } catch {
        await removeBackup(repo, undoId);
        fail(`${entry.label} changed, so it isn't deleted.`, 409);
      }
      const undo = { id: undoId, kind: "delete", ref: entry.ref, branch: entry.branch, label: entry.label, op: "undo", summary: `Undo: ${entry.summary}`, oldTip: entry.newTip, newTip: null, time };
      await writeLog(repo, [...(await readLog(repo)), undo]);
      return { id: undoId, branch: entry.branch, newTip: entry.newTip };
    }
    if (current !== null) fail(`${entry.label} exists again, so it isn't recreated.`, 409);
    await createBackup(repo, undoId, entry.oldTip);
    try {
      await run(repo, ["update-ref", "-m", `git-tm: undo ${id} (backup ${undoId})`, entry.ref, entry.oldTip, ""]);
    } catch {
      await removeBackup(repo, undoId);
      fail(`${entry.label} exists again, so it isn't recreated.`, 409);
    }
    const redo = { id: undoId, kind: "create", ref: entry.ref, branch: entry.branch, label: entry.label, op: "undo", summary: `Undo: ${entry.summary}`, oldTip: null, newTip: entry.oldTip, time };
    await writeLog(repo, [...(await readLog(repo)), redo]);
    return { id: undoId, branch: entry.branch, newTip: entry.oldTip };
  }

  if (kind === "checkout") {
    // Switch back to where HEAD was, but only if nobody moved HEAD since.
    if (!entry.to || !entry.from || !sameHead(await headState(repo), entry.to)) fail("HEAD moved since this checkout. Switch back yourself.", 409);
    if (entry.from.branch && !(await branchTip(repo, entry.from.branch))) fail(`${entry.from.branch} no longer exists.`, 409);
    const undoId = newId();
    await createBackup(repo, undoId, entry.to.sha);
    const back = entry.from.branch ? { branch: entry.from.branch, sha: await branchTip(repo, entry.from.branch) } : { branch: null, sha: entry.from.sha };
    try {
      await switchTo(repo, back, `git-tm: undo ${id} (backup ${undoId})`);
    } catch (e) {
      await removeBackup(repo, undoId);
      throw e;
    }
    const undo = { id: undoId, kind: "checkout", branch: back.branch, label: back.branch || back.sha.slice(0, 7), op: "undo", summary: `Undo: ${entry.summary}`, from: entry.to, to: back, oldTip: entry.to.sha, newTip: back.sha, time };
    await writeLog(repo, [...(await readLog(repo)), undo]);
    return { id: undoId, branch: back.branch, newTip: back.sha };
  }

  if (restoring) {
    if (typeof newBranch !== "string" || newBranch.startsWith("-") || newBranch.length > 255) fail("Invalid branch name");
    try {
      await run(repo, ["check-ref-format", "--branch", newBranch]);
    } catch {
      fail(`Invalid branch name: ${newBranch.slice(0, 80)}`);
    }
    if (await branchTip(repo, newBranch)) fail(`A branch named ${newBranch} already exists`, 409);
    try {
      await run(repo, ["update-ref", "-m", `git-tm: restore backup ${id}`, `refs/heads/${newBranch}`, entry.oldTip, ""]);
    } catch (e) {
      fail(`Couldn't create ${newBranch}: ${e.message}`, 409);
    }
    return { branch: newBranch, newTip: entry.oldTip };
  }

  const current = await branchTip(repo, entry.branch);
  if (current !== entry.newTip) {
    fail(`${entry.branch} has moved since this edit. Restore the old timeline as a new branch instead.`, 409);
  }
  const [a, b] = await Promise.all([readCommit(repo, entry.newTip), readCommit(repo, entry.oldTip)]);
  const undoId = newId();
  await createBackup(repo, undoId, entry.newTip);
  try {
    await moveBranch(repo, {
      branch: entry.branch,
      oldTip: entry.newTip,
      newTip: entry.oldTip,
      treePreserving: a.tree === b.tree,
      label: `git-tm: undo ${id} (backup ${undoId})`,
    });
  } catch (e) {
    await removeBackup(repo, undoId);
    throw e;
  }
  const undo = { id: undoId, kind: "move", branch: entry.branch, op: "undo", summary: `Undo: ${entry.summary}`, oldTip: entry.newTip, newTip: entry.oldTip, time };
  await writeLog(repo, [...(await readLog(repo)), undo]);
  return { id: undoId, branch: entry.branch, newTip: entry.oldTip };
}
