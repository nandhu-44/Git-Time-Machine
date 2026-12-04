"use strict";
// Finds the lines picked in the editor in the last commit's copy of the file. Line history (git log -L)
// counts lines in a commit, so without this an uncommitted edit above the picked lines would make it
// follow the wrong ones. Pure, so node:test covers it (test/line-map.test.js).

/** A text's lines as git counts them: LF or CRLF, and no extra empty line after a final newline. */
function splitLines(text) {
  const s = String(text ?? "");
  if (!s) return [];
  const lines = s.split(/\r?\n/);
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** How many lines two arrays share at the start, and then at the end. */
function commonEnds(a, b) {
  const most = Math.min(a.length, b.length);
  let pre = 0;
  while (pre < most && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < most - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  return { pre, suf };
}

/**
 * Myers' diff of two arrays of line ids, as the runs that differ: { a0, a1, b0, b1 } means a[a0, a1)
 * became b[b0, b1). Null when that takes more than `maxEdits` added and removed lines, which also caps
 * the memory: one row of the search per edit, so about maxEdits² numbers at most.
 */
function diffRuns(a, b, maxEdits) {
  const n = a.length;
  const m = b.length;
  const limit = Math.min(n + m, maxEdits);
  const off = limit + 1;
  const v = new Int32Array(2 * limit + 3); // v[off + k]: the furthest x reached on diagonal k = x - y
  const trace = [];
  for (let d = 0; d <= limit; d++) {
    trace.push(v.slice(off - d, off + d + 1)); // diagonals -d..d before step d, to walk back from the end
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[off + k] = x;
      if (x >= n && y >= m) return walkBack(trace, d, n, m);
    }
  }
  return null;
}

/** The runs of the shortest edit path that reached (n, m) at step `steps`, first to last. */
function walkBack(trace, steps, n, m) {
  const runs = [];
  let run = null;
  let x = n;
  let y = m;
  for (let d = steps; d > 0; d--) {
    const v = trace[d]; // v[k + d] is diagonal k
    const k = x - y;
    const down = k === -d || (k !== d && v[k - 1 + d] < v[k + 1 + d]);
    const pk = down ? k + 1 : k - 1;
    const px = v[pk + d];
    const py = px - pk;
    // This step's edit takes (px, py) to (sx, sy); equal lines follow it up to (x, y).
    const sx = down ? px : px + 1;
    const sy = down ? py + 1 : py;
    if (run && x > sx) {
      runs.push(run); // equal lines separate it from the run found before (which comes after it)
      run = null;
    }
    run ??= { a0: sx, a1: sx, b0: sy, b1: sy };
    run.a0 = px;
    run.b0 = py;
    x = px;
    y = py;
  }
  if (run) runs.push(run);
  return runs.reverse();
}

/** The runs of lines that differ between two arrays of lines (see diffRuns), or null if too many do. */
function lineRuns(a, b, { maxEdits = 2000, ends = commonEnds(a, b) } = {}) {
  const { pre, suf } = ends;
  // Diff only what's between the common start and end, as numbers: comparing those is much cheaper
  // than comparing strings.
  const ids = new Map();
  const id = (line) => {
    let i = ids.get(line);
    if (i === undefined) ids.set(line, (i = ids.size));
    return i;
  };
  const runs = diffRuns(Int32Array.from(a.slice(pre, a.length - suf), id), Int32Array.from(b.slice(pre, b.length - suf), id), maxEdits);
  return runs && runs.map((r) => ({ a0: r.a0 + pre, a1: r.a1 + pre, b0: r.b0 + pre, b1: r.b1 + pre }));
}

/**
 * Where lines `start`..`end` (1-based) of `newText` are in `oldText`, as { start, end } in its lines.
 * A changed line counts as the lines it replaced, so the history includes the line as it was before
 * the edit. Null when none of the lines are in `oldText` (all were added since); undefined when the
 * two texts are too different to match up.
 */
function mapLineRange(oldText, newText, start, end = start, { maxEdits = 2000 } = {}) {
  const a = splitLines(oldText);
  const b = splitLines(newText);
  if (start > end) [start, end] = [end, start];
  const s = Math.max(1, start) - 1; // 0-based, inclusive
  const e = Math.min(end, b.length) - 1;
  if (s > e || !a.length) return null;

  // Picked lines before the first difference or after the last one, the usual case, need no diff.
  const ends = commonEnds(a, b);
  if (e < ends.pre) return { start: s + 1, end: e + 1 };
  const shift = a.length - b.length;
  if (s >= b.length - ends.suf) return { start: s + 1 + shift, end: e + 1 + shift };

  const runs = lineRuns(a, b, { maxEdits, ends });
  if (!runs) return undefined;
  let lo = Infinity;
  let hi = -Infinity;
  let r = 0; // the first run that doesn't end before line j
  for (let j = s; j <= e; j++) {
    while (r < runs.length && runs[r].b1 <= j) r++;
    const run = runs[r];
    let from;
    let to;
    if (run && run.b0 <= j) {
      if (run.a1 === run.a0) continue; // an added line
      from = run.a0;
      to = run.a1 - 1;
    } else {
      const before = runs[r - 1]; // equal lines are as far apart as they are after the run before them
      from = to = j + (before ? before.a1 - before.b1 : 0);
    }
    if (from < lo) lo = from;
    if (to > hi) hi = to;
  }
  return lo === Infinity ? null : { start: lo + 1, end: hi + 1 };
}

module.exports = { splitLines, lineRuns, mapLineRange };
