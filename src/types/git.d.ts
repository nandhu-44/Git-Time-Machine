/**
 * Stands for the working tree (uncommitted changes) wherever a revision is accepted as a target.
 * @example
 * // Every uncommitted change, staged or not:
 * const { files } = await repo.files("HEAD", WORKTREE);
 */
export const WORKTREE: "WORKTREE";
/**
 * Stands for the staging area: compare a commit with INDEX for the staged changes, or INDEX with
 * WORKTREE for the changes not staged yet. `blob()` reads the staged copy of a file with it.
 * @example
 * const staged = await repo.files("HEAD", INDEX);
 * const notStaged = await repo.files(INDEX, WORKTREE);
 */
export const INDEX: "INDEX";

/**
 * Error thrown for git failures and invalid input. `status` is an HTTP-style code (400, 404, 500, 504).
 * @example
 * try {
 *   await repo.commit("no-such-branch");
 * } catch (err) {
 *   if (err instanceof GitError && err.status === 404) console.log("Unknown revision");
 * }
 */
export class GitError extends Error {
  constructor(message: string, status?: number);
  /** HTTP-style code: 400 for bad input, 404 for an unknown revision or path, 504 for a timeout. */
  status: number;
}

/** Options for `git()` and `repo.run()`. */
export interface GitOptions {
  /** Resolve with a Buffer instead of a string. */
  raw?: boolean;
  /** Written to git's stdin. */
  input?: string | Buffer;
  /** Stop reading after this many bytes of output. With `raw`, the Buffer's `truncated` says whether this happened. Default 64 MB. */
  maxBytes?: number;
  /** Kill git after this many milliseconds. Default 60 000. */
  timeout?: number;
  /** Extra environment variables for this git process. */
  env?: Record<string, string>;
}

/**
 * Run git in `cwd` with a clean, non-interactive environment and resolve with its stdout.
 * @param cwd The folder to run git in.
 * @param args git's arguments, without "git". Nothing goes through a shell.
 * @param options Output format, stdin, limits and environment.
 * @example
 * const head = (await git(".", ["rev-parse", "HEAD"])).trim();
 * const raw = await git(".", ["cat-file", "blob", `${head}:README.md`], { raw: true });
 */
export function git(cwd: string, args: string[], options: GitOptions & { raw: true }): Promise<Buffer & { truncated: boolean }>;
/** With `allowExit`, the listed non-zero exit codes (and 0) resolve with stdout and the code instead of throwing. */
export function git(cwd: string, args: string[], options: GitOptions & { allowExit: number[] }): Promise<{ stdout: string; code: number }>;
export function git(cwd: string, args: string[], options?: GitOptions): Promise<string>;

/**
 * Validate a user-supplied revision so it can never be read as a git option. Returns it unchanged or throws GitError.
 * @param rev A revision from user input.
 * @example
 * checkRev("main~2"); // "main~2"
 * try {
 *   checkRev("--output=/tmp/x");
 * } catch (err) {
 *   console.log(err.status); // 400: it would have been read as an option
 * }
 */
export function checkRev(rev: string): string;

/**
 * Open the repository containing `dir` (any folder inside it works). Throws GitError if there is none.
 * @param dir Any folder inside the repository.
 * @returns The repository, ready to read.
 * @example
 * const repo = await openRepo(".");
 * console.log(repo.name, repo.root);
 */
export function openRepo(dir: string): Promise<Repo>;

/**
 * Turn a remote URL (https or ssh) into a browsable https URL, or null.
 * @param url A remote URL, as `git remote get-url` prints it.
 * @example
 * webUrl("git@github.com:nandhu-44/Git-Time-Machine.git"); // "https://github.com/nandhu-44/Git-Time-Machine"
 */
export function webUrl(url: string | null | undefined): string | null;

/** A branch, tag or HEAD decoration on a commit. */
export interface Ref {
  type: "head" | "branch" | "remote" | "tag" | "detached";
  name: string;
}

/** A commit as History lists it. */
export interface CommitSummary {
  hash: string;
  parents: string[];
  author: string;
  email: string;
  /** Author date, Unix seconds. */
  date: number;
  committer: string;
  committerEmail: string;
  /** Commit date, Unix seconds. */
  commitDate: number;
  refs: Ref[];
  subject: string;
}

/** A commit with its full message. */
export interface Commit extends CommitSummary {
  body: string;
}

/** What `info()` reports about a repository. */
export interface RepoInfo {
  name: string;
  root: string;
  bare: boolean;
  /** Current branch, or null when HEAD is detached. */
  branch: string | null;
  head: string | null;
  branches: { name: string; target: string; upstream: string | null; ahead: number; behind: number; gone: boolean; date: number }[];
  remotes: { name: string; remote: string; short: string; target: string; date: number }[];
  tags: { name: string; target: string; annotated: boolean; message: string; date: number }[];
  /** Number of changed or untracked paths in the working tree. */
  changes: number;
  /** Paths with staged changes. */
  staged: number;
  /** Tracked paths with changes that aren't staged. */
  unstaged: number;
  /** Untracked paths (not ignored). */
  untracked: number;
  /** Stashes, newest first. `ref` is like "stash@{0}"; `message` is the stash's own description. */
  stashes: { hash: string; ref: string; message: string; date: number }[];
  emptyTree: string;
  remoteUrl: string | null;
  gitVersion: string | null;
}

/** Options for `log()`. */
export interface LogOptions {
  /** Revision to start from. Default: HEAD plus every branch, remote and tag. */
  ref?: string;
  skip?: number;
  /** Page size, 1 to 2000. Default 300. */
  limit?: number;
  /** Commit message contains this text (case-insensitive). */
  message?: string;
  /** Author name or email contains this text. */
  author?: string;
  /** Commits that add or remove this string (`git log -S`). */
  code?: string;
  /** Only commits touching this path. */
  path?: string;
  /** Follow renames of `path`. */
  follow?: boolean;
}

/** One page of `log()`. */
export interface LogPage {
  commits: CommitSummary[];
  /** False when a filter makes the graph meaningless. */
  graph: boolean;
  /** True when there are no more pages. */
  done: boolean;
}

/** A changed file, as `files()` lists it. */
export interface FileChange {
  /** A, M, D, R (renamed), C (copied), T (type change) or ? (untracked). */
  status: string;
  path: string;
  oldPath?: string;
  similarity?: number;
  oldMode?: string;
  newMode?: string;
  additions: number;
  deletions: number;
  binary: boolean;
}

/** What `files()` returns. */
export interface FileList {
  from: string;
  to: string;
  files: FileChange[];
  additions: number;
  deletions: number;
}

/** Diff options for `files()` and `patch()`. */
export interface DiffOptions {
  ignoreWhitespace?: boolean;
}

/** What `patch()` returns. */
export interface Patch {
  /** Unified diff text. */
  patch: string;
  truncated: boolean;
}

/** What `range()` returns: a trip through history. */
export interface Range {
  /** Commits only in `to`: applied by the move, newest first. */
  added: CommitSummary[];
  /** Commits only in `from`: undone by the move, newest first. */
  removed: CommitSummary[];
  /** Snapshots to step through, in order. The last entry is `to`. */
  path: CommitSummary[];
  addedCount: number;
  removedCount: number;
  mergeBase: string | null;
  /** True when the trip is so long that `path` only covers its first 500 steps on each side. */
  truncated: boolean;
}

/** A file or folder in `tree()`. */
export interface TreeEntry {
  name: string;
  path: string;
  type: "tree" | "blob" | "commit";
  mode: string;
  oid: string;
  size: number | null;
}

/** What `blob()` returns. */
export interface Blob {
  path: string;
  size: number;
  binary: boolean;
  truncated?: boolean;
  content: string;
}

/** What `blame()` returns. */
export interface Blame {
  rev: string;
  path: string;
  /** Commit id for each line of the file. */
  lines: string[];
  /** Each line's number in the commit that last changed it (that commit's copy of the file). */
  orig: number[];
  commits: Record<string, BlameCommit>;
}

/** A commit in `Blame.commits`. */
export interface BlameCommit {
  author?: string;
  email?: string;
  date?: number;
  subject?: string;
  /** The file's name in this commit: older than `Blame.path` if it was renamed since. */
  path?: string;
  /** The parent the lines came from, and the file's name there. Missing for a root or boundary commit. */
  previous?: { hash: string; path: string };
  /** The history stops here (a root commit, or the edge of a shallow clone). */
  boundary?: boolean;
}

/** Options for `lineHistory()`. */
export interface LineHistoryOptions {
  /** Revision whose copy of the file the line numbers refer to. Default: `"HEAD"`. */
  rev?: string;
  /** The file, relative to the repository root. */
  path: string;
  /** First line, counting from 1. */
  start: number;
  /** Last line, inclusive. Default: `start`. */
  end?: number;
  skip?: number;
  /** Page size, 1 to 100. Default 30. */
  limit?: number;
}

/** A commit in `LineHistory.commits`. */
export interface LineChange {
  hash: string;
  parents: string[];
  author: string;
  email: string;
  /** Author date, Unix seconds. */
  date: number;
  subject: string;
  /** The file's name in this commit: older than `LineHistory.path` if it was renamed since. Missing for a merge. */
  path?: string;
  /** The file's name in the parent, when this commit renamed it. */
  oldPath?: string;
  /** Unified diff of just the tracked lines. Empty for a merge: its branches' commits show the changes. */
  patch: string;
}

/** What `lineHistory()` returns. */
export interface LineHistory {
  /** The commit the line numbers refer to. */
  rev: string;
  path: string;
  start: number;
  end: number;
  /** Newest first. */
  commits: LineChange[];
  /** True when there are no more pages. */
  done: boolean;
}

/** Options for `reflog()`. */
export interface ReflogOptions {
  /** Ref whose reflog to read. Default: `"HEAD"`. */
  ref?: string;
  skip?: number;
  /** Page size, 1 to 1000. Default 200. */
  limit?: number;
}

/** A movement in `ReflogPage.entries`. */
export interface ReflogEntry {
  hash: string;
  /** Selector such as `HEAD@{0}`. */
  selector: string;
  /** Numeric reflog index (0 = newest). */
  index: number;
  /** Parsed action kind such as `commit`, `amend`, `checkout`, `reset`, `rebase`, `merge`, `pull`. */
  action: string;
  /** Reflog message (`%gs`). */
  message: string;
  /** When the movement occurred, Unix seconds. */
  date: number;
  author: string;
  email: string;
  subject: string;
  refs: Ref[];
  /** True when the commit is not reachable from any local branch, remote branch, or tag. */
  orphaned: boolean;
}

/** One page of `reflog()`. */
export interface ReflogPage {
  entries: ReflogEntry[];
  /** True when there are no more entries. */
  done: boolean;
}

/** What `insights()` returns. */
export interface Insights {
  total: number;
  first: number | null;
  last: number | null;
  /** Commits per day, keyed YYYY-MM-DD (local time). */
  days: Record<string, number>;
  /** punch[day 0-6, Sunday first][hour 0-23] = commits. */
  punch: number[][];
  contributorCount: number;
  /** Top 100 by commit count. */
  contributors: { name: string; email: string; commits: number; first: number; last: number }[];
}

/**
 * A repository opened with openRepo(). Methods accept any revision git understands
 * (branch, tag, commit id, HEAD~3, ...); results for immutable objects are cached.
 */
export interface Repo {
  /** The repository's top folder. */
  readonly root: string;
  /** Its .git folder (or the repository itself, when bare). */
  readonly gitDir: string;
  readonly bare: boolean;
  /** The top folder's name. */
  readonly name: string;
  /** The empty tree's id, for diffs against nothing (SHA-1 or SHA-256). */
  readonly emptyTree: string;

  /**
   * Run git in this repository.
   * @param args git's arguments, without "git".
   * @param options Output format, stdin, limits and environment.
   * @example
   * const count = Number((await repo.run(["rev-list", "--count", "HEAD"])).trim());
   */
  run(args: string[], options?: GitOptions): Promise<string>;
  /**
   * Full commit id for a revision, or WORKTREE.
   * @param rev Any revision git understands, or WORKTREE.
   * @example
   * const id = await repo.resolve("HEAD~1");
   */
  resolve(rev: string): Promise<string>;
  /**
   * The current branch, branches and tags, stashes, and how many changes aren't committed.
   * @example
   * const { branch, branches, changes } = await repo.info();
   * for (const b of branches) console.log(b.name, `${b.ahead} ahead, ${b.behind} behind`);
   */
  info(): Promise<RepoInfo>;
  /**
   * Changes whenever refs, HEAD or the index change: compare two to see if anything moved.
   * @example
   * const before = await repo.fingerprint();
   * // ... later
   * if ((await repo.fingerprint()) !== before) console.log("The repository changed");
   */
  fingerprint(): Promise<string>;
  /**
   * One page of history, newest first, optionally filtered.
   * @param options Where to start, the page, and filters.
   * @example
   * const { commits, done } = await repo.log({ ref: "main", limit: 20 });
   * const mine = await repo.log({ author: "ada", path: "src", limit: 50 });
   */
  log(options?: LogOptions): Promise<LogPage>;
  /**
   * A commit with its full message, and the branches and tags on it.
   * @param rev Any revision.
   * @example
   * const { subject, body, author, date } = await repo.commit("HEAD");
   */
  commit(rev: string): Promise<Commit>;
  /**
   * Branches, remote branches and tags whose history contains `rev`.
   * @param rev Any revision.
   * @example
   * const { branches, tags } = await repo.containedIn("HEAD~3");
   */
  containedIn(rev: string): Promise<{ branches: string[]; remotes: string[]; tags: string[] }>;
  /**
   * Changed files from `from` to `to`. `from` may be "" (empty tree); `to` may be WORKTREE.
   * @param from The starting point: a revision, "" for nothing, or INDEX.
   * @param to The end point: a revision, INDEX or WORKTREE.
   * @param options Diff options.
   * @example
   * const { files, additions, deletions } = await repo.files("HEAD~1", "HEAD");
   * for (const f of files) console.log(f.status, f.path, `+${f.additions} -${f.deletions}`);
   */
  files(from: string, to: string, options?: DiffOptions): Promise<FileList>;
  /**
   * The unified diff of one file between two points.
   * @param from The starting point.
   * @param to The end point.
   * @param file The file's path (its name at `to`).
   * @param oldFile Its name at `from`, when it was renamed.
   * @param options Diff options, and `context` lines around each change (default 3).
   * @example
   * const { patch } = await repo.patch("HEAD~1", "HEAD", "README.md");
   */
  patch(from: string, to: string, file: string, oldFile?: string, options?: DiffOptions & { context?: number }): Promise<Patch>;
  /**
   * What moving from `from` to `to` applies and undoes, and the snapshots on the way: time travel.
   * @param from Where the trip starts.
   * @param to Where it ends: a revision or WORKTREE.
   * @example
   * const trip = await repo.range("HEAD~3", "HEAD");
   * console.log(`${trip.addedCount} commits applied, ${trip.removedCount} undone`);
   * for (const step of trip.path) console.log(step.hash.slice(0, 7), step.subject);
   */
  range(from: string, to: string): Promise<Range>;
  /**
   * A folder's files and subfolders at a commit.
   * @param rev Any revision.
   * @param dir The folder, relative to the repository root. Default: the top folder.
   * @example
   * const { entries } = await repo.tree("HEAD", "src");
   */
  tree(rev: string, dir?: string): Promise<{ rev: string; path: string; entries: TreeEntry[] }>;
  /**
   * A file's contents at a commit (or with INDEX, the staged copy). Large files are cut at 2 MB.
   * @param rev Any revision, or INDEX.
   * @param file The file's path.
   * @example
   * const { content, binary } = await repo.blob("HEAD", "README.md");
   */
  blob(rev: string, file: string): Promise<Blob>;
  /**
   * The commit that last changed each line of a file, and where each line came from.
   * @param rev Any revision.
   * @param file The file's path.
   * @example
   * const { lines, commits } = await repo.blame("HEAD", "README.md");
   * console.log(`Line 1 is from ${commits[lines[0]].subject}`);
   */
  blame(rev: string, file: string): Promise<Blame>;
  /**
   * The commits that changed some lines of a file, with how they changed (`git log -L`), following renames.
   * @param options The file, the lines, the revision they refer to, and the page.
   * @example
   * const { commits, done } = await repo.lineHistory({ path: "README.md", start: 1, end: 3 });
   * for (const c of commits) console.log(c.hash.slice(0, 7), c.subject);
   */
  lineHistory(options: LineHistoryOptions): Promise<LineHistory>;
  /**
   * Recent reflog entries (default HEAD) with orphaned-commit detection.
   * @param options Which ref, and the page.
   * @example
   * const { entries } = await repo.reflog({ limit: 20 });
   * const lost = entries.filter((e) => e.orphaned);
   */
  reflog(options?: ReflogOptions): Promise<ReflogPage>;
  /**
   * Activity for one revision, or for all branches when omitted.
   * @param ref A revision, or nothing for every branch, remote and tag.
   * @example
   * const { total, contributors } = await repo.insights();
   * console.log(`${total} commits by ${contributors.length} people`);
   */
  insights(ref?: string): Promise<Insights>;
  /** `git fetch --all --prune`: the one network write git-tm makes. */
  fetch(): Promise<string>;
}
