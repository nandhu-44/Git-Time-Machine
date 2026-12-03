import type { Repo } from "./git.js";

/** The kinds of edit edit mode supports. */
export type EditType = "reword" | "author" | "squash" | "drop" | "revert";

export interface EditOptions {
  type: EditType;
  /** The commit to edit (any revision git understands). */
  commit: string;
  /** Local branch whose history changes. Default: the current branch. */
  branch?: string;
  /** New message for reword; optional combined message for squash; optional message for revert. */
  message?: string;
  /** New author for the "author" edit. `date` is Unix seconds; the original time zone is kept. A missing name or email keeps the commit's own. */
  author?: { name?: string; email?: string; date?: number };
}

export interface EditPlan {
  type: EditType;
  branch: string;
  ref: string;
  oldTip: string;
  newTip: string;
  target: string;
  targetSubject: string;
  summary: string;
  /** Old commits and what replaces them (`new` is null for a dropped commit). */
  rewritten: { old: string; new: string | null; subject: string }[];
  /** New commits that rewrite nothing (revert). */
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

export interface EditResult {
  id: string;
  branch: string;
  oldTip: string;
  newTip: string;
}

export interface EditBackup extends EditResult {
  op: EditType | "undo";
  summary: string;
  /** Unix seconds. */
  time: number;
  /** Where the branch is now. */
  current: string | null;
  /** True while the branch is still exactly where the edit left it. */
  canUndo: boolean;
}

/** Work out an edit without changing anything. Throws GitError (409 with `conflicts` for conflicting drops and reverts). */
export function planEdit(repo: Repo, options: EditOptions): Promise<EditPlan>;
/** Apply a plan: backs up the old tip, then moves the branch only if it hasn't moved since planning. */
export function applyEdit(repo: Repo, plan: EditPlan, options?: { allowPushed?: boolean }): Promise<EditResult>;
/** Edits made by git-tm, newest first. */
export function listBackups(repo: Repo): Promise<EditBackup[]>;
/** Undo an edit, or with `newBranch` restore the old timeline as a new branch. */
export function undoEdit(repo: Repo, id: string, options?: { newBranch?: string }): Promise<{ id?: string; branch: string; newTip: string }>;
