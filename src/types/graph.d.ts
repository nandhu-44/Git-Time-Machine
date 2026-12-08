/** One row of the commit graph, set on each commit as `commit.g` by `layout()`. */
export interface GraphRow {
  /** Column of this commit's node. */
  col: number;
  /** Columns whose line comes from the row above into the node. */
  up: number[];
  /** Columns the node's line continues into, one per parent. */
  down: number[];
  /** Columns that run straight through this row. */
  pass: number[];
  /** [from, to] lanes that move to another column in this row. */
  shift: [number, number][];
  /** Number of columns this row needs. */
  width: number;
}

/** Where the graph's lanes are, carried from one page of commits to the next. */
export interface LayoutState {
  lanes: (string | null)[];
  seen: Set<string>;
}

/**
 * Fresh layout state.
 * @example
 * const state = createLayout();
 */
export function createLayout(): LayoutState;

/**
 * Lay out commits (newest first, children before parents), continuing from `state`
 * so pages can be appended. Sets `commit.g` on each commit.
 * @param state From createLayout(), or the last call, to continue with the next page.
 * @param commits Commits with `hash` and `parents`, newest first.
 * @example
 * const state = createLayout();
 * const { commits } = await repo.log({ limit: 50 });
 * layout(state, commits);
 * for (const c of commits) console.log(c.g.col, c.subject);
 */
export function layout<T extends { hash: string; parents: string[] }>(state: LayoutState, commits: T[]): LayoutState;

/** Width of one graph lane, in pixels, as rowSvg() draws it. */
export const LANE_W: number;

/**
 * SVG markup for one row of the graph.
 * @param g A commit's row, from layout().
 * @param options The row's height, the most lanes to draw, and whether it's a merge or HEAD.
 * @example
 * const { commits } = await repo.log({ limit: 20 });
 * layout(createLayout(), commits);
 * const svg = rowSvg(commits[0].g, { height: 34, maxLanes: 12 });
 */
export function rowSvg(g: GraphRow, options: { height: number; maxLanes: number; merge?: boolean; head?: boolean }): string;
