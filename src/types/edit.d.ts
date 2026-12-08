import type { Repo } from "./git.js";

/**
 * The kinds of edit edit mode supports. History edits (reword … revert, cherry-pick) move a branch;
 * "branch" and "tag" create a new ref at a commit; "checkout" switches HEAD and the working tree.
 */
export type EditType = "reword" | "author" | "squash" | "drop" | "revert" | "cherry-pick" | "branch" | "tag" | "checkout";

/**
 * Every kind of edit, in the order the Edit dialog lists them.
 * @example
 * if (!EDIT_OPS.includes(type)) throw new Error(`Unknown edit: ${type}`);
 */
export const EDIT_OPS: readonly EditType[];

/** What to change, for `planEdit()`. */
export interface EditOptions {
  type: EditType;
  /** The commit to edit (any revision git understands). */
  commit: string;
  /**
   * Local branch whose history changes (default: the current branch). For "cherry-pick", the branch
   * that receives the copy; for "checkout", the branch to switch to (omit it to detach at `commit`).
   */
  branch?: string;
  /** Name of the new branch or tag, for "branch" and "tag". */
  name?: string;
  /** New message for reword; optional combined message for squash; optional message for revert. */
  message?: string;
  /** New author for the "author" edit. `date` is Unix seconds; the original time zone is kept. A missing name or email keeps the commit's own. */
  author?: { name?: string; email?: string; date?: number };
}

/** An edit worked out by `planEdit()`, ready to preview and apply. */
export interface EditPlan {
  type: EditType;
  /** The branch that changes, the new branch, or the branch checked out (null for a tag or a detached checkout). */
  branch: string | null;
  ref: string;
  /** Null for "branch" and "tag", which create a ref. */
  oldTip: string | null;
  newTip: string;
  /** For "branch" and "tag": the new ref's short name. */
  name?: string;
  /** For "checkout": HEAD before and after. `branch` is null for a detached HEAD. */
  from?: { branch: string | null; sha: string | null };
  to?: { branch: string | null; sha: string };
  target: string;
  targetSubject: string;
  summary: string;
  /** Old commits and what replaces them (`new` is null for a dropped commit). */
  rewritten: { old: string; new: string | null; subject: string }[];
  /** New commits that rewrite nothing (revert, cherry-pick). */
  added: { new: string; subject: string }[];
  /** True when the final tree is unchanged, so the working tree is never touched. */
  treePreserving: boolean;
  /** Remote branches that already have the affected commits. Applying then needs `allowPushed`. */
  pushed: string[];
  /** Other refs that keep pointing at the old commits. */
  otherRefs: { branches: string[]; tags: string[] };
  /** Number of signed commits that lose their signature. */
  signed: number;
  warnings: string[];
  /** Whether the branch is checked out in this worktree. */
  checkedOut: boolean;
}

/** What `applyEdit()` did. `id` names its backup, for `undoEdit()`. */
export interface EditResult {
  id: string;
  branch: string | null;
  oldTip: string | null;
  newTip: string | null;
}

/** An edit made by git-tm, as `listBackups()` lists it. */
export interface EditBackup extends EditResult {
  op: EditType | "undo";
  /** What the entry did: moved a branch, created or deleted a ref, or switched HEAD. */
  kind: "move" | "create" | "delete" | "checkout";
  /** The ref created or deleted ("create"/"delete"). */
  ref?: string;
  /** Short name to show, such as "topic" or "tag v1.0". */
  label?: string;
  summary: string;
  /** Unix seconds. */
  time: number;
  /** Where the branch (or ref, or HEAD) is now. */
  current: string | null;
  /** True while things are still exactly as the edit left them. */
  canUndo: boolean;
}

/**
 * Work out an edit without changing anything. Throws GitError (409 with `conflicts` for conflicting drops and reverts).
 * @param repo The repository.
 * @param options What to change.
 * @example
 * const plan = await planEdit(repo, { type: "reword", commit: "HEAD~2", message: "Fix the parser" });
 * console.log(plan.summary, plan.warnings);
 */
export function planEdit(repo: Repo, options: EditOptions): Promise<EditPlan>;
/**
 * Apply a plan: backs up first, then changes things only if they are still as planned (compare-and-swap).
 * @param repo The repository.
 * @param plan A plan from planEdit().
 * @param options `allowPushed` to rewrite commits a remote branch already has.
 * @example
 * const plan = await planEdit(repo, { type: "drop", commit: "HEAD~1" });
 * const { id, newTip } = await applyEdit(repo, plan);
 */
export function applyEdit(repo: Repo, plan: EditPlan, options?: { allowPushed?: boolean }): Promise<EditResult>;
/**
 * Edits made by git-tm, newest first.
 * @param repo The repository.
 * @example
 * for (const b of await listBackups(repo)) console.log(b.summary, b.canUndo ? "(can undo)" : "");
 */
export function listBackups(repo: Repo): Promise<EditBackup[]>;
/**
 * Undo an edit, or with `newBranch` restore the old timeline as a new branch.
 * @param repo The repository.
 * @param id The edit's id, from applyEdit() or listBackups().
 * @param options `newBranch` to keep both: the old history comes back as this new branch.
 * @example
 * const { id } = await applyEdit(repo, await planEdit(repo, { type: "drop", commit: "HEAD" }));
 * await undoEdit(repo, id);
 */
export function undoEdit(repo: Repo, id: string, options?: { newBranch?: string }): Promise<{ id?: string; branch: string | null; newTip: string | null }>;
