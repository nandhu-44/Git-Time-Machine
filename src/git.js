// Thin, dependency-free wrapper around the git CLI.
// Every command uses machine-readable output (NUL / record separators) so
// commit messages, file names and refs with odd characters parse correctly.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, readFile, readlink, realpath, stat } from "node:fs/promises";
import path from "node:path";

export const WORKTREE = "WORKTREE";
/** The staging area: compare a commit with it (staged changes) or it with WORKTREE (changes not staged). */
export const INDEX = "INDEX";

const GLOBAL_ARGS = [
  "--no-pager",
  "-c", "core.quotepath=off",
  "-c", "color.ui=false",
  "-c", "log.showSignature=false",
];

const MB = 1024 * 1024;
const RS = "\x1e"; // record separator
const FS = "\x00"; // field separator

export class GitError extends Error {
  constructor(message, status = 500) {
    super(message);
    this.status = status;
  }
}

/**
 * Run git and resolve with stdout: a string, or with `raw` a Buffer that has `truncated` set.
 * `env` adds environment variables (for example GIT_AUTHOR_* for commit-tree).
 * `allowExit` lists non-zero exit codes that are results rather than failures: for those
 * (and for 0) it resolves with `{ stdout, code }` instead of a plain string. `git merge-tree
 * --write-tree` uses exit code 1 to report conflicts, with the details on stdout.
 */
export function git(cwd, args, { raw = false, input, maxBytes = 64 * MB, timeout = 60_000, env, allowExit } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn("git", [...GLOBAL_ARGS, ...args], {
      cwd,
      windowsHide: true,
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: "0",
        GIT_OPTIONAL_LOCKS: "0",
        GIT_PAGER: "cat",
        LC_ALL: "C",
        ...env,
      },
    });
    const out = [];
    const err = [];
    let size = 0;
    let truncated = false;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeout);

    child.stdout.on("data", (chunk) => {
      if (truncated) return;
      size += chunk.length;
      if (size > maxBytes) {
        truncated = true;
        out.push(chunk.subarray(0, chunk.length - (size - maxBytes)));
        child.kill();
      } else {
        out.push(chunk);
      }
    });
    child.stderr.on("data", (chunk) => err.push(chunk));
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(new GitError(e.code === "ENOENT" ? "git was not found in PATH" : e.message));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) return reject(new GitError(`git ${args[0]} timed out`, 504));
      const buf = Buffer.concat(out);
      if (allowExit && (code === 0 || allowExit.includes(code))) {
        return resolve({ stdout: buf.toString("utf8"), code });
      }
      if (code !== 0 && !truncated) {
        const msg = Buffer.concat(err).toString().trim().split("\n").pop() || `git ${args[0]} failed`;
        return reject(new GitError(msg.replace(/^(fatal|error): /, ""), 400));
      }
      if (raw) return resolve(Object.assign(buf, { truncated }));
      resolve(buf.toString("utf8"));
    });
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

const tryGit = (cwd, args, opts) => git(cwd, args, opts).catch(() => null);

// ---------------------------------------------------------------- validation

/** User supplied revision: never let it be parsed as an option. */
export function checkRev(rev) {
  if (typeof rev !== "string" || !rev || rev.length > 512 || rev.startsWith("-") || /[\s\x00-\x1f\x7f]/.test(rev)) {
    throw new GitError(`Invalid revision: ${String(rev).slice(0, 80)}`, 400);
  }
  return rev;
}

function checkPath(p) {
  if (typeof p !== "string" || p.length > 4096 || p.includes("\0")) throw new GitError("Invalid path", 400);
  return p.replace(/^\/+/, "");
}

// ---------------------------------------------------------------- repository

export async function openRepo(dir) {
  const inside = await tryGit(dir, ["rev-parse", "--is-bare-repository", "--absolute-git-dir"]);
  if (inside === null) throw new GitError(`Not a git repository: ${dir}`, 400);
  const [bare, gitDir] = inside.trim().split("\n");
  const isBare = bare === "true";
  const root = isBare ? gitDir : (await git(dir, ["rev-parse", "--show-toplevel"])).trim();
  const emptyTree = (await git(root, ["hash-object", "-t", "tree", "--stdin"], { input: "" })).trim();
  return new Repo(path.resolve(root), path.resolve(gitDir), isBare, emptyTree);
}

/** Small LRU for results keyed by immutable object ids. */
class Cache {
  constructor(limit = 400) {
    this.limit = limit;
    this.map = new Map();
  }
  async get(key, fn) {
    if (this.map.has(key)) {
      const v = this.map.get(key);
      this.map.delete(key);
      this.map.set(key, v);
      return v;
    }
    const pending = fn();
    this.map.set(key, pending);
    if (this.map.size > this.limit) this.map.delete(this.map.keys().next().value);
    try {
      return await pending;
    } catch (e) {
      this.map.delete(key);
      throw e;
    }
  }
}

const LOG_FORMAT = ["%H", "%P", "%an", "%ae", "%at", "%cn", "%ce", "%ct", "%D", "%s"].join("%x00") + "%x1e";

function parseLog(out) {
  const commits = [];
  for (const rec of out.split(RS)) {
    const r = rec.replace(/^\n/, "");
    if (!r) continue;
    const [hash, parents, an, ae, at, cn, ce, ct, refs, subject] = r.split(FS);
    if (!hash || hash.length < 40) continue;
    commits.push({
      hash,
      parents: parents ? parents.split(" ") : [],
      author: an,
      email: ae,
      date: Number(at),
      committer: cn,
      committerEmail: ce,
      commitDate: Number(ct),
      refs: parseDecorations(refs),
      subject: subject ?? "",
    });
  }
  return commits;
}

/** Parse %D produced with --decorate=full, so local and remote branches are unambiguous. */
function parseDecorations(s) {
  if (!s) return [];
  const refs = [];
  for (let part of s.split(", ")) {
    part = part.trim();
    let type = null;
    if (part.startsWith("HEAD -> ")) {
      part = part.slice(8);
      type = "head";
    } else if (part === "HEAD") {
      refs.push({ type: "detached", name: "HEAD" });
      continue;
    } else if (part.startsWith("tag: ")) {
      part = part.slice(5);
    }
    if (part.startsWith("refs/heads/")) refs.push({ type: type || "branch", name: part.slice(11) });
    else if (part.startsWith("refs/remotes/") && !part.endsWith("/HEAD")) refs.push({ type: "remote", name: part.slice(13) });
    else if (part.startsWith("refs/tags/")) refs.push({ type: "tag", name: part.slice(10) });
  }
  return refs;
}

/** Merge `git diff --raw -z` and `--numstat -z` output into one file list. */
function parseFileChanges(rawOut, numOut) {
  const files = [];
  const raw = rawOut.split(FS);
  for (let i = 0; i < raw.length - 1; ) {
    const meta = raw[i++];
    if (!meta.startsWith(":")) continue;
    const [oldMode, newMode, , , statusField = "M"] = meta.slice(1).split(" ");
    const status = statusField[0];
    const oldPath = raw[i++];
    const newPath = status === "R" || status === "C" ? raw[i++] : oldPath;
    files.push({
      status,
      similarity: statusField.length > 1 ? Number(statusField.slice(1)) : undefined,
      path: newPath,
      oldPath: oldPath !== newPath ? oldPath : undefined,
      oldMode,
      newMode,
      additions: 0,
      deletions: 0,
      binary: false,
    });
  }

  // numstat -z: "a\td\tpath\0", or for renames "a\td\t\0old\0new\0"
  const byPath = new Map(files.map((f) => [f.path, f]));
  const num = numOut.split(FS);
  for (let i = 0; i < num.length - 1; ) {
    const m = num[i++].match(/^(-|\d+)\t(-|\d+)\t([\s\S]*)$/);
    if (!m) continue;
    let p = m[3];
    if (p === "") {
      i++; // old path
      p = num[i++];
    }
    const f = byPath.get(p);
    if (!f) continue;
    if (m[1] === "-") f.binary = true;
    else {
      f.additions = Number(m[1]);
      f.deletions = Number(m[2]);
    }
  }
  return files;
}

function isBinary(buf) {
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

// `git log -L` prints each commit's header and then a diff of just the tracked lines. Every diff line
// starts with a marker (" ", "+", "-", "@", "\", or the "diff"/"---"/"+++" header), so a record
// separator at the start of a line can only begin the next commit.
const LINE_FORMAT = "%x1e" + ["%H", "%P", "%an", "%ae", "%at", "%s"].join("%x00");

function parseLineLog(out, truncated) {
  const records = `\n${out}`.split(`\n${RS}`).slice(1);
  if (truncated) records.pop(); // cut off part way through
  const commits = [];
  for (const rec of records) {
    const nl = rec.indexOf("\n");
    const [hash, parents, author, email, date, subject] = (nl === -1 ? rec : rec.slice(0, nl)).split(FS);
    if (!hash || hash.length < 40) continue;
    // Only newlines are trimmed: a blank line in the range is a context line holding a single space.
    const body = nl === -1 ? "" : rec.slice(nl + 1).replace(/^\n+/, "").replace(/\n+$/, "");
    const entry = { hash, parents: parents ? parents.split(" ") : [], author, email, date: Number(date), subject: subject ?? "" };
    if (body) {
      // The file's name in this commit, which is older than the name asked for when it was renamed since.
      const { oldPath, newPath } = diffPaths(body);
      if (newPath) entry.path = newPath;
      if (oldPath && newPath && oldPath !== newPath) entry.oldPath = oldPath;
    }
    // A merge comes without a diff: the commits on its branches show the changes.
    entry.patch = body ? `${body}\n` : "";
    commits.push(entry);
  }
  return commits;
}

/** The two names in a one-file diff's "--- a/…" and "+++ b/…" lines; /dev/null gives undefined. */
function diffPaths(patch) {
  let oldPath;
  let newPath;
  for (const line of patch.split("\n")) {
    if (line.startsWith("@@")) break;
    if (line.startsWith("--- ")) oldPath = diffSide(line.slice(4), "a/");
    else if (line.startsWith("+++ ")) newPath = diffSide(line.slice(4), "b/");
  }
  return { oldPath, newPath };
}

function diffSide(s, prefix) {
  const name = s.replace(/\t$/, ""); // git adds a tab after some names, for patch(1)
  if (name === "/dev/null") return undefined;
  const p = name.startsWith('"') ? unquoteC(name) : name;
  return p.startsWith(prefix) ? p.slice(prefix.length) : p;
}

const C_ESCAPES = { a: "\x07", b: "\b", t: "\t", n: "\n", v: "\v", f: "\f", r: "\r", '"': '"', "\\": "\\" };

/** Undo git's quoting of unusual file names: "a/tab\there", with octal escapes for single bytes. */
function unquoteC(s) {
  if (s.length < 2 || !s.endsWith('"')) return s;
  const parts = [];
  for (const [, esc, text] of s.slice(1, -1).matchAll(/\\([0-7]{3}|[\s\S])|([^\\]+)/g)) {
    if (text !== undefined) parts.push(Buffer.from(text, "utf8"));
    else if (/^[0-7]{3}$/.test(esc)) parts.push(Buffer.from([parseInt(esc, 8) & 0xff]));
    else parts.push(Buffer.from(C_ESCAPES[esc] ?? esc, "utf8"));
  }
  return Buffer.concat(parts).toString("utf8");
}

class Repo {
  constructor(root, gitDir, bare, emptyTree) {
    this.root = root;
    this.gitDir = gitDir;
    this.bare = bare;
    this.emptyTree = emptyTree;
    this.name = path.basename(bare ? root.replace(/[\\/]\.git$/, "").replace(/\.git$/, "") : root);
    this.cache = new Cache();
  }

  run(args, opts) {
    return git(this.root, args, opts);
  }

  /** Resolve any revision to a full commit id (or WORKTREE). */
  async resolve(rev) {
    if (rev === WORKTREE || rev === INDEX) {
      if (this.bare) throw new GitError("Bare repositories have no working tree", 400);
      return rev;
    }
    checkRev(rev);
    const out = await tryGit(this.root, ["rev-parse", "--verify", "--quiet", `${rev}^{commit}`]);
    if (out) return out.trim();
    // Like `git checkout`: a branch that only exists on one remote resolves to it.
    const remote = /^[\w./-]+$/.test(rev) ? await tryGit(this.root, ["for-each-ref", "--format=%(objectname)", `refs/remotes/*/${rev}`]) : null;
    const hits = remote ? [...new Set(remote.trim().split("\n").filter(Boolean))] : [];
    if (hits.length === 1) return (await this.run(["rev-parse", "--verify", `${hits[0]}^{commit}`])).trim();
    throw new GitError(`Unknown revision: ${rev}`, 404);
  }

  // ---------------------------------------------------------- overview

  async info() {
    const [branch, head, refsOut, remoteUrl, statusOut, version, stashOut] = await Promise.all([
      tryGit(this.root, ["symbolic-ref", "--quiet", "--short", "HEAD"]),
      tryGit(this.root, ["rev-parse", "--verify", "--quiet", "HEAD"]),
      this.run([
        "for-each-ref",
        "--sort=-creatordate",
        "--format=%(refname)%00%(objectname)%00%(*objectname)%00%(upstream:short)%00%(upstream:track,nobracket)%00%(creatordate:unix)%00%(contents:subject)",
        "refs/heads",
        "refs/remotes",
        "refs/tags",
      ]),
      tryGit(this.root, ["config", "--get", "remote.origin.url"]),
      this.bare ? null : tryGit(this.root, ["status", "--porcelain=v1", "-z", "--untracked-files=normal"]),
      tryGit(this.root, ["version"]),
      this.bare ? null : tryGit(this.root, ["stash", "list", "--format=%H%x00%gd%x00%gs%x00%ct"]),
    ]);

    const branches = [];
    const remotes = [];
    const tags = [];
    for (const line of refsOut.split("\n")) {
      if (!line) continue;
      const [ref, oid, peeled, upstream, track, date, subject] = line.split(FS);
      const target = peeled || oid;
      if (ref.startsWith("refs/heads/")) {
        const t = { ahead: 0, behind: 0, gone: track === "gone" };
        for (const m of track.matchAll(/(ahead|behind) (\d+)/g)) t[m[1]] = Number(m[2]);
        branches.push({ name: ref.slice(11), target, upstream: upstream || null, ...t, date: Number(date) });
      } else if (ref.startsWith("refs/remotes/")) {
        const name = ref.slice(13);
        if (name.endsWith("/HEAD")) continue;
        const slash = name.indexOf("/");
        remotes.push({ name, remote: name.slice(0, slash), short: name.slice(slash + 1), target, date: Number(date) });
      } else if (ref.startsWith("refs/tags/")) {
        tags.push({ name: ref.slice(10), target, annotated: Boolean(peeled), message: peeled ? subject : "", date: Number(date) });
      }
    }

    // Porcelain v1: "XY path", X = staged state, Y = working tree state, "??" = untracked.
    let changes = 0;
    let staged = 0;
    let unstaged = 0;
    let untracked = 0;
    if (statusOut) {
      const parts = statusOut.split(FS);
      for (let i = 0; i < parts.length; i++) {
        if (!parts[i]) continue;
        changes++;
        const x = parts[i][0];
        const y = parts[i][1];
        if (x === "?") untracked++;
        else {
          if (x !== " " && x !== "!") staged++;
          if (y !== " " && y !== "!") unstaged++;
        }
        if (x === "R" || x === "C") i++; // rename source follows
      }
    }

    const stashes = [];
    for (const line of (stashOut || "").split("\n")) {
      if (!line) continue;
      const [hash, ref, message, date] = line.split(FS);
      stashes.push({ hash, ref, message, date: Number(date) });
    }

    return {
      name: this.name,
      root: this.root,
      bare: this.bare,
      branch: branch ? branch.trim() : null,
      head: head ? head.trim() : null,
      branches,
      remotes,
      tags,
      changes,
      staged,
      unstaged,
      untracked,
      stashes,
      emptyTree: this.emptyTree,
      remoteUrl: webUrl(remoteUrl?.trim()),
      gitVersion: version?.trim().replace(/^git version /, "") ?? null,
    };
  }

  /** Cheap fingerprint the UI polls to notice repository changes. */
  async fingerprint() {
    const [refs, head, sym, index] = await Promise.all([
      this.run(["for-each-ref", "--format=%(objectname) %(refname)"]),
      tryGit(this.root, ["rev-parse", "--quiet", "--verify", "HEAD"]),
      tryGit(this.root, ["symbolic-ref", "--quiet", "HEAD"]),
      stat(path.join(this.gitDir, "index")).then((s) => s.mtimeMs, () => 0),
    ]);
    return createHash("sha1").update(`${refs}|${head}|${sym}|${index}`).digest("hex");
  }

  // ---------------------------------------------------------- history

  /**
   * One page of history.
   * ref: revision to start from (default: every branch, remote and tag).
   * message / author / code (pickaxe) / path narrow the result.
   */
  async log({ ref, skip = 0, limit = 300, message, author, code, path: p, follow = false } = {}) {
    const max = Math.min(2000, Math.max(1, limit | 0));
    const args = ["log", "--decorate=full", `--format=${LOG_FORMAT}`, "--date-order", `--skip=${Math.max(0, skip | 0)}`, `--max-count=${max}`];
    const filtered = Boolean(message || author || code || (p && follow));
    if (message) args.push("--fixed-strings", "--regexp-ignore-case", `--grep=${message}`);
    if (author) args.push("--regexp-ignore-case", `--author=${escapeRegex(author)}`);
    if (code) args.push(`-S${code}`);
    if (p && follow) args.push("--follow");
    else if (p && !filtered) args.push("--parents"); // rewritten parents keep the graph connected
    if (ref) {
      args.push(await this.resolve(ref));
    } else {
      const head = await tryGit(this.root, ["rev-parse", "--verify", "--quiet", "HEAD"]);
      if (!head && !(await this.hasRefs())) return { commits: [], graph: true, done: true };
      if (head) args.push("HEAD");
      args.push("--branches", "--remotes", "--tags");
    }
    args.push("--");
    if (p) args.push(checkPath(p));
    const out = await this.run(args);
    const commits = parseLog(String(out));
    return { commits, graph: !filtered, done: commits.length < max };
  }

  async hasRefs() {
    const out = await tryGit(this.root, ["for-each-ref", "--count=1", "--format=x", "refs/heads", "refs/remotes", "refs/tags"]);
    return Boolean(out && out.trim());
  }

  async commit(rev) {
    const hash = await this.resolve(rev);
    if (hash === WORKTREE) return this.worktreeCommit();
    // The commit itself never changes, so it is cached; the branches and tags on it can, so they are read each time.
    const [c, refs] = await Promise.all([
      this.cache.get(`commit:${hash}`, async () => {
        const out = await this.run(["show", "-s", "--format=%H%x00%P%x00%an%x00%ae%x00%at%x00%cn%x00%ce%x00%ct%x00%B", hash]);
        const [h, parents, an, ae, at, cn, ce, ct, ...body] = out.split(FS);
        const message = body.join("").replace(/\s+$/, "");
        const nl = message.indexOf("\n");
        return {
          hash: h,
          parents: parents ? parents.split(" ") : [],
          author: an,
          email: ae,
          date: Number(at),
          committer: cn,
          committerEmail: ce,
          commitDate: Number(ct),
          subject: nl === -1 ? message : message.slice(0, nl),
          body: nl === -1 ? "" : message.slice(nl + 1).replace(/^\n+/, ""),
        };
      }),
      this.run(["log", "-1", "--no-walk", "--decorate=full", "--format=%D", hash]),
    ]);
    return { ...c, refs: parseDecorations(refs.trim()) };
  }

  async worktreeCommit() {
    const head = await tryGit(this.root, ["rev-parse", "--verify", "--quiet", "HEAD"]);
    return {
      hash: WORKTREE,
      parents: head ? [head.trim()] : [],
      subject: "Uncommitted changes",
      body: "",
      author: "",
      email: "",
      date: Math.floor(Date.now() / 1000),
      refs: [],
    };
  }

  /** Branches and tags whose history contains a commit. */
  async containedIn(rev) {
    const hash = await this.resolve(rev);
    const out = await this.run(
      ["for-each-ref", "--contains", hash, "--format=%(refname)", "refs/heads", "refs/remotes", "refs/tags"],
      { timeout: 20_000 },
    );
    const res = { branches: [], remotes: [], tags: [] };
    for (const r of out.split("\n")) {
      if (r.startsWith("refs/heads/")) res.branches.push(r.slice(11));
      else if (r.startsWith("refs/remotes/") && !r.endsWith("/HEAD")) res.remotes.push(r.slice(13));
      else if (r.startsWith("refs/tags/")) res.tags.push(r.slice(10));
    }
    return res;
  }

  // ---------------------------------------------------------- diffs

  /**
   * `from` may be "" (the empty tree, for root commits); `to` may be WORKTREE. INDEX works as the
   * target of a commit (staged changes) or as the source for WORKTREE (changes not staged yet).
   */
  async endpoints(from, to) {
    const a = from ? await this.resolve(from) : this.emptyTree;
    const b = await this.resolve(to);
    if (a === WORKTREE) throw new GitError("The working tree can only be the target of a comparison", 400);
    if (a === INDEX && b !== WORKTREE) throw new GitError("The staging area can only be compared with the working tree", 400);
    return [a, b];
  }

  diffArgs(a, b, extra) {
    if (a === INDEX) return ["diff", ...extra]; // index -> working tree
    if (b === INDEX) return ["diff", "--cached", ...extra, a]; // commit -> index
    return b === WORKTREE ? ["diff", ...extra, a] : ["diff", ...extra, a, b];
  }

  async files(from, to, { ignoreWhitespace = false } = {}) {
    const [a, b] = await this.endpoints(from, to);
    const compute = async () => {
      const ws = ignoreWhitespace ? ["-w"] : [];
      const [raw, num] = await Promise.all([
        this.run(this.diffArgs(a, b, ["--raw", "-z", "-M", "--no-abbrev"])),
        this.run(this.diffArgs(a, b, ["--numstat", "-z", "-M", ...ws])),
      ]);
      const files = parseFileChanges(raw, num);
      if (b === WORKTREE) {
        const untracked = await this.run(["ls-files", "--others", "--exclude-standard", "-z"]);
        for (const p of untracked.split(FS)) {
          if (p) files.push({ status: "?", path: p, additions: 0, deletions: 0, binary: false });
        }
      }
      return files;
    };
    const live = b === WORKTREE || b === INDEX; // the staging area and working tree change; commits don't
    const files = live ? await compute() : await this.cache.get(`files:${a}:${b}:${ignoreWhitespace}`, compute);
    let additions = 0;
    let deletions = 0;
    for (const f of files) {
      additions += f.additions;
      deletions += f.deletions;
    }
    return { from: a, to: b, files, additions, deletions };
  }

  async patch(from, to, file, oldFile, { ignoreWhitespace = false, context = 3 } = {}) {
    const [a, b] = await this.endpoints(from, to);
    const p = checkPath(file);
    const paths = oldFile && oldFile !== file ? [checkPath(oldFile), p] : [p];
    const ctx = Math.min(100000, Math.max(0, context | 0));
    const compute = async () => {
      const args = this.diffArgs(a, b, ["-M", `-U${ctx}`, "--no-ext-diff", ...(ignoreWhitespace ? ["-w"] : [])]);
      const out = await this.run([...args, "--", ...paths], { raw: true, maxBytes: 4 * MB });
      return { patch: out.toString("utf8"), truncated: out.truncated };
    };
    if (b === WORKTREE) {
      const res = await compute();
      if (!res.patch) {
        const tracked = await tryGit(this.root, ["ls-files", "--error-unmatch", "--", p]);
        if (tracked === null) return this.untrackedPatch(p);
      }
      return res;
    }
    if (b === INDEX) return compute();
    return this.cache.get(`patch:${a}:${b}:${paths.join("\0")}:${ignoreWhitespace}:${ctx}`, compute);
  }

  async untrackedPatch(p) {
    const full = path.resolve(this.root, p);
    if (!full.startsWith(this.root + path.sep)) throw new GitError("Invalid path", 400);
    const info = await lstat(full).catch(() => null);
    if (!info) return { patch: "", truncated: false };
    // Like git: a symlink's content is its target, never the file it points to.
    if (info.isSymbolicLink()) {
      const target = await readlink(full);
      return { patch: `new file mode 120000\n--- /dev/null\n+++ b/${p}\n@@ -0,0 +1 @@\n+${target}\n\\ No newline at end of file\n`, truncated: false };
    }
    // A symlinked folder on the way must not lead outside the repository either.
    const [realRoot, realFull] = await Promise.all([realpath(this.root), realpath(full)]);
    if (!realFull.startsWith(realRoot + path.sep)) throw new GitError("Invalid path", 400);
    const buf = await readFile(full).catch(() => null);
    if (!buf) return { patch: "", truncated: false };
    if (isBinary(buf)) return { patch: `Binary files /dev/null and b/${p} differ\n`, truncated: false };
    const text = buf.subarray(0, 2 * MB).toString("utf8");
    if (!text) return { patch: "", truncated: false };
    const lines = text.replace(/\n$/, "").split("\n");
    return {
      patch: `--- /dev/null\n+++ b/${p}\n@@ -0,0 +1,${lines.length} @@\n` + lines.map((l) => "+" + l).join("\n") + "\n",
      truncated: buf.length > 2 * MB,
    };
  }

  /**
   * What happens when you move from commit `from` to commit `to`:
   *   added   - commits only in `to` (applied by the move), newest first
   *   removed - commits only in `from` (undone by the move), newest first
   *   path    - snapshots to step through, in order: back from `from` along
   *             its first parents to the common ancestor, then forward along
   *             `to`'s first parents. The last entry is `to`.
   */
  async range(from, to) {
    const a = await this.resolve(from);
    const b = await this.resolve(to);
    const empty = { added: [], removed: [], path: [], addedCount: 0, removedCount: 0, mergeBase: null, truncated: false };
    if (a === WORKTREE || b === WORKTREE || a === INDEX || b === INDEX || a === b) return empty;
    const log = (...args) => this.run(["log", "--decorate=full", `--format=${LOG_FORMAT}`, ...args]).then(parseLog);
    const MAX = 500;
    const LIMIT = `--max-count=${MAX}`;
    const [counts, baseOut, added, removed, down, up] = await Promise.all([
      this.run(["rev-list", "--left-right", "--count", `${a}...${b}`]),
      tryGit(this.root, ["merge-base", a, b]),
      log("--date-order", LIMIT, b, `^${a}`),
      log("--date-order", LIMIT, a, `^${b}`),
      log("--first-parent", LIMIT, a, `^${b}`),
      log("--first-parent", LIMIT, b, `^${a}`),
    ]);
    const [removedCount, addedCount] = counts.trim().split(/\s+/).map(Number);
    const mergeBase = baseOut ? baseOut.trim() : null;

    const path = down.slice(1); // stepping back from `from` (itself excluded)
    if (down.length && mergeBase && mergeBase !== b) path.push((await log("-1", mergeBase))[0]);
    path.push(...up.reverse()); // then forward to `to`
    if (!path.length || path[path.length - 1].hash !== b) path.push((await log("-1", b))[0]);

    // Very long trips only include the first MAX steps on each side.
    const truncated = down.length === MAX || up.length === MAX;
    return { added, removed, path, addedCount, removedCount, mergeBase, truncated };
  }

  // ---------------------------------------------------------- browsing

  async tree(rev, dir = "") {
    const hash = await this.resolve(rev);
    if (hash === WORKTREE || hash === INDEX) throw new GitError("Pick a commit to browse", 400);
    const d = checkPath(dir).replace(/\/+$/, "");
    return this.cache.get(`tree:${hash}:${d}`, async () => {
      const out = await this.run(["ls-tree", "-z", "-l", hash, ...(d ? ["--", d + "/"] : [])]);
      const entries = [];
      for (const rec of out.split(FS)) {
        if (!rec) continue;
        const tab = rec.indexOf("\t");
        const [mode, type, oid, size] = rec.slice(0, tab).split(/\s+/);
        const full = rec.slice(tab + 1);
        entries.push({ name: full.split("/").pop(), path: full, type, mode, oid, size: size === "-" ? null : Number(size) });
      }
      const order = { tree: 0, commit: 1, blob: 2 };
      entries.sort((x, y) => order[x.type] - order[y.type] || x.name.localeCompare(y.name));
      return { rev: hash, path: d, entries };
    });
  }

  async blob(rev, file) {
    const hash = await this.resolve(rev);
    if (hash === WORKTREE) throw new GitError("Pick a commit to browse", 400);
    const p = checkPath(file);
    // ":path" is the staged copy of a file (used by VS Code's diff editor for staged changes).
    const read = async () => {
      const spec = hash === INDEX ? `:${p}` : `${hash}:${p}`;
      const size = Number((await this.run(["cat-file", "-s", spec])).trim());
      const limit = 2 * MB;
      const buf = await this.run(["cat-file", "blob", spec], { raw: true, maxBytes: limit });
      if (isBinary(buf)) return { path: p, size, binary: true, content: "" };
      return { path: p, size, binary: false, truncated: size > limit, content: buf.toString("utf8") };
    };
    return hash === INDEX ? read() : this.cache.get(`blob:${hash}:${p}`, read);
  }

  async blame(rev, file) {
    const hash = await this.resolve(rev);
    if (hash === WORKTREE || hash === INDEX) throw new GitError("Pick a commit to blame", 400);
    const p = checkPath(file);
    return this.cache.get(`blame:${hash}:${p}`, async () => {
      const out = await this.run(["blame", "--porcelain", "-w", hash, "--", p], { maxBytes: 32 * MB, timeout: 120_000 });
      const commits = {};
      const lines = [];
      const orig = []; // each line's number in the commit that last changed it, for "before this change"
      let cur = null;
      let curOrig = 0;
      // Names come C-quoted when they hold a tab, a newline or a quote (core.quotepath=off keeps the rest).
      const name = (s) => (s.startsWith('"') ? unquoteC(s) : s);
      for (const line of out.split("\n")) {
        if (line.startsWith("\t")) {
          lines.push(cur);
          orig.push(curOrig);
          continue;
        }
        const head = line.match(/^([0-9a-f]{40,64}) (\d+) \d+/);
        if (head) {
          cur = head[1];
          curOrig = Number(head[2]);
          commits[cur] ??= {};
          continue;
        }
        const sp = line.indexOf(" ");
        const key = sp === -1 ? line : line.slice(0, sp);
        const val = line.slice(sp + 1);
        if (key === "author") commits[cur].author = val;
        else if (key === "author-mail") commits[cur].email = val.replace(/^<|>$/g, "");
        else if (key === "author-time") commits[cur].date = Number(val);
        else if (key === "summary") commits[cur].subject = val;
        else if (key === "filename") commits[cur].path = name(val);
        else if (key === "boundary") commits[cur].boundary = true;
        else if (key === "previous") {
          // The parent the line came from and the file's name there (older if it was renamed since).
          const at = val.indexOf(" ");
          commits[cur].previous = { hash: val.slice(0, at), path: name(val.slice(at + 1)) };
        }
      }
      return { rev: hash, path: p, lines, orig, commits };
    });
  }

  /**
   * How lines start..end of a file at `rev` came to be: the commits that changed them, newest first,
   * each with a diff of just those lines (`git log -L`). git follows the lines as code around them
   * moves, and back through renames.
   */
  async lineHistory({ rev = "HEAD", path: file, start, end = start, skip = 0, limit = 30 } = {}) {
    const hash = await this.resolve(rev);
    if (hash === WORKTREE || hash === INDEX) throw new GitError("Pick a commit to see the history of its lines", 400);
    const p = checkPath(file);
    if (!p) throw new GitError("Invalid path", 400);
    let a = Number(start);
    let b = Number(end);
    if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || a < 1 || b < 1) throw new GitError("Invalid line range", 400);
    if (a > b) [a, b] = [b, a];
    const max = Math.min(100, Math.max(1, limit | 0));
    const from = Math.max(0, skip | 0);
    return this.cache.get(`lines:${hash}:${a}:${b}:${from}:${max}:${p}`, async () => {
      // -L takes the path inside its own argument and allows no pathspec, so the path can't go after
      // "--" here. It can't be read as an option either: the argument always starts with "-L<a>,<b>:".
      // The prefixes are explicit because diff.noprefix or diff.mnemonicPrefix would change them.
      const out = await this.run(
        ["log", `-L${a},${b}:${p}`, `--format=${LINE_FORMAT}`, "--no-ext-diff", "--src-prefix=a/", "--dst-prefix=b/", `--skip=${from}`, `--max-count=${max}`, hash],
        { raw: true, maxBytes: 16 * MB, timeout: 120_000 },
      );
      const commits = parseLineLog(out.toString("utf8"), out.truncated);
      // Not even one commit fit: asking for the next page would only get the same cut-off answer.
      if (out.truncated && !commits.length) throw new GitError("These lines changed too much in one commit to show. Pick fewer lines.", 413);
      return { rev: hash, path: p, start: a, end: b, commits, done: !out.truncated && commits.length < max };
    });
  }

  // ---------------------------------------------------------- reflog

  async reflog({ ref = "HEAD", skip = 0, limit = 200 } = {}) {
    checkRev(ref);
    const n = Math.max(1, Math.min(Number(limit) || 200, 1000));
    const offset = Math.max(0, Number(skip) || 0);
    const format = ["%H", "%gd", "%gs", "%ct", "%an", "%ae", "%s", "%D"].join("%x00") + "%x1e";
    const out = await tryGit(this.root, [
      "reflog",
      "show",
      `--format=${format}`,
      "--decorate=full",
      "--date=unix",
      `--skip=${offset}`,
      `-n`,
      String(n + 1),
      ref,
    ]);
    if (!out) return { entries: [], done: true };

    const entries = [];
    for (const rec of out.split(RS)) {
      const r = rec.replace(/^\n/, "");
      if (!r) continue;
      const [hash, gd, gs, ct, an, ae, subject, refs] = r.split(FS);
      if (!hash || hash.length < 40) continue;
      const idx = offset + entries.length;
      const tsMatch = gd ? gd.match(/@\{(\d+)\}$/) : null;
      const message = gs ?? "";
      entries.push({
        hash,
        selector: `${ref}@{${idx}}`,
        index: idx,
        action: parseReflogAction(message),
        message,
        date: tsMatch ? Number(tsMatch[1]) : Number(ct) || 0,
        author: an ?? "",
        email: ae ?? "",
        subject: subject ?? "",
        refs: parseDecorations(refs),
        orphaned: false,
      });
    }

    const done = entries.length <= n;
    if (!done) entries.pop();

    if (entries.length) {
      const unique = [...new Set(entries.map((e) => e.hash))];
      const lostOut = await tryGit(this.root, ["rev-list", "--stdin", "--not", "--branches", "--remotes", "--tags"], {
        input: unique.join("\n") + "\n",
      });
      if (lostOut) {
        const lost = new Set(lostOut.trim().split("\n").filter(Boolean));
        for (const e of entries) e.orphaned = lost.has(e.hash);
      }
    }

    return { entries, done };
  }

  // ---------------------------------------------------------- insights

  async insights(ref) {
    const target = ref ? await this.resolve(ref) : null;
    const key = `insights:${target ?? "*"}:${await this.fingerprint()}`;
    return this.cache.get(key, async () => {
      const args = ["log", "--format=%at%x00%aN%x00%aE", "--use-mailmap", "--no-merges"];
      if (target) args.push(target);
      else if (await this.hasRefs()) args.push("--branches", "--remotes", "--tags");
      else return emptyInsights();
      const out = await this.run(args, { maxBytes: 512 * MB, timeout: 180_000 });
      const days = {};
      const punch = Array.from({ length: 7 }, () => Array(24).fill(0));
      const people = new Map();
      let first = Infinity;
      let last = 0;
      let total = 0;
      for (const line of out.split("\n")) {
        if (!line) continue;
        const [t, name, email] = line.split(FS);
        const ts = Number(t);
        total++;
        if (ts < first) first = ts;
        if (ts > last) last = ts;
        const d = new Date(ts * 1000);
        const day = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
        days[day] = (days[day] || 0) + 1;
        punch[d.getDay()][d.getHours()]++;
        const k = (email || name).toLowerCase();
        const p = people.get(k) || { name, email, commits: 0, first: ts, last: ts };
        p.commits++;
        if (ts < p.first) p.first = ts;
        if (ts > p.last) p.last = ts;
        people.set(k, p);
      }
      const contributors = [...people.values()].sort((a, b) => b.commits - a.commits);
      return {
        total,
        first: total ? first : null,
        last: total ? last : null,
        days,
        punch,
        contributorCount: contributors.length,
        contributors: contributors.slice(0, 100),
      };
    });
  }

  // ---------------------------------------------------------- network

  fetch() {
    return this.run(["fetch", "--all", "--prune", "--quiet"], { timeout: 180_000 });
  }
}

function parseReflogAction(msg) {
  if (!msg) return "other";
  const lower = msg.toLowerCase();
  if (lower.startsWith("commit (amend):")) return "amend";
  if (lower.startsWith("commit (merge):")) return "merge";
  if (lower.startsWith("commit (initial):") || lower.startsWith("commit:")) return "commit";
  if (lower.startsWith("rebase")) return "rebase";
  if (lower.startsWith("pull")) return "pull";
  const m = lower.match(/^([a-z][a-z0-9-]*)(?=[:\s]|$)/);
  return m ? m[1] : "other";
}

function emptyInsights() {
  return { total: 0, first: null, last: null, days: {}, punch: Array.from({ length: 7 }, () => Array(24).fill(0)), contributorCount: 0, contributors: [] };
}

const pad = (n) => String(n).padStart(2, "0");

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Turn a remote URL into a browsable https URL (GitHub, GitLab, ...). */
export function webUrl(url) {
  if (!url) return null;
  let m = url.match(/^(?:ssh:\/\/)?[\w.-]+@([\w.-]+)(?::\d+)?[:/](.+?)(?:\.git)?\/?$/);
  if (m) return `https://${m[1]}/${m[2]}`;
  m = url.match(/^https?:\/\/(?:[^@/]+@)?([^/]+)\/(.+?)(?:\.git)?\/?$/);
  if (m) return `https://${m[1]}/${m[2]}`;
  return null;
}
