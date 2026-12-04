// Matching editor lines to the last commit's lines (vscode/line-map.cjs), used by VS Code's Open Line
// History so uncommitted edits don't shift which lines git log -L follows.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { splitLines, lineRuns, mapLineRange } = require("../vscode/line-map.cjs");

const text = (...lines) => lines.map((l) => `${l}\n`).join("");
const OLD = text("a", "b", "c", "d", "e", "f", "g", "h");

test("lines are counted like git counts them", () => {
  assert.deepEqual(splitLines(""), []);
  assert.deepEqual(splitLines("a"), ["a"]);
  assert.deepEqual(splitLines("a\n"), ["a"]);
  assert.deepEqual(splitLines("a\r\nb\r\n"), ["a", "b"]);
  assert.deepEqual(splitLines("\n"), [""]);
  assert.deepEqual(splitLines("a\n\nb"), ["a", "", "b"]);
});

test("unchanged files map lines to themselves, whatever the line endings", () => {
  assert.deepEqual(mapLineRange(OLD, OLD, 3, 5), { start: 3, end: 5 });
  assert.deepEqual(mapLineRange(OLD, OLD.replaceAll("\n", "\r\n"), 2, 2), { start: 2, end: 2 });
  assert.deepEqual(mapLineRange(OLD, OLD.slice(0, -1), 8), { start: 8, end: 8 }, "no final newline");
  assert.deepEqual(mapLineRange(OLD, OLD, 5, 3), { start: 3, end: 5 }, "either way round");
  assert.deepEqual(mapLineRange(OLD, OLD, 7, 50), { start: 7, end: 8 }, "the editor's empty last line");
});

test("lines added or removed above the picked ones shift them", () => {
  assert.deepEqual(mapLineRange(OLD, text("new", "new2", "a", "b", "c", "d", "e", "f", "g", "h"), 5, 6), { start: 3, end: 4 });
  assert.deepEqual(mapLineRange(OLD, text("a", "d", "e", "f", "g", "h"), 2, 3), { start: 4, end: 5 });
  // Edits on both sides of the picked lines.
  assert.deepEqual(mapLineRange(OLD, text("x", "a", "b", "c", "d", "e", "h"), 4, 5), { start: 3, end: 4 });
});

test("a changed line maps to the line it replaced", () => {
  assert.deepEqual(mapLineRange(OLD, text("a", "b", "C!", "d", "e", "f", "g", "h"), 3), { start: 3, end: 3 });
  // Two lines became three: any of the three is the two it replaced.
  const edited = text("a", "b", "x", "y", "z", "e", "f", "g", "h");
  assert.deepEqual(mapLineRange(OLD, edited, 4), { start: 3, end: 4 });
  assert.deepEqual(mapLineRange(OLD, edited, 2, 6), { start: 2, end: 5 });
});

test("lines added since the last commit have nothing to map to", () => {
  const added = text("a", "b", "new", "new2", "c", "d", "e", "f", "g", "h");
  assert.equal(mapLineRange(OLD, added, 3, 4), null);
  assert.deepEqual(mapLineRange(OLD, added, 2, 5), { start: 2, end: 3 }, "the committed lines around them still count");
  assert.equal(mapLineRange("", text("a"), 1), null, "an empty file in the commit");
  assert.equal(mapLineRange(OLD, OLD, 20, 30), null, "past the end of the editor's text");
});

test("removed lines between picked lines stay in the range", () => {
  assert.deepEqual(mapLineRange(OLD, text("a", "b", "f", "g", "h"), 2, 3), { start: 2, end: 6 });
});

test("files too different to match up say so, unless the picked lines are outside the changes", () => {
  const rewritten = text("a", "1", "2", "3", "4", "5", "6", "h");
  assert.equal(mapLineRange(OLD, rewritten, 4, 4, { maxEdits: 4 }), undefined);
  assert.deepEqual(mapLineRange(OLD, rewritten, 1, 1, { maxEdits: 4 }), { start: 1, end: 1 });
  assert.deepEqual(mapLineRange(OLD, rewritten, 8, 8, { maxEdits: 4 }), { start: 8, end: 8 });
  assert.deepEqual(mapLineRange(OLD, rewritten, 4, 4), { start: 2, end: 7 });
});

test("a large file with a few edits maps quickly", () => {
  const big = Array.from({ length: 100_000 }, (_, i) => `line ${i % 5000}`);
  const edited = [...big];
  edited.splice(50_000, 3, "changed");
  edited.splice(10, 0, "added");
  const [from, to] = [big.join("\n"), edited.join("\n")];
  const t0 = performance.now();
  // Between the two edits, so the lines in between are diffed: one line was added above.
  assert.deepEqual(mapLineRange(from, to, 30_001), { start: 30_000, end: 30_000 });
  assert.deepEqual(mapLineRange(from, to, 50_002), { start: 50_001, end: 50_003 }, "the line that replaced three");
  // After both: 3 lines became 1 and one was added, so line 60,000 is now line 59,999.
  assert.deepEqual(mapLineRange(from, to, 59_999), { start: 60_000, end: 60_000 });
  assert.ok(performance.now() - t0 < 2000, "fast");
});

// A small seeded random generator, so a failure can be replayed.
function rng(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function lcsLength(a, b) {
  let prev = new Array(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    const row = [0];
    for (let j = 1; j <= b.length; j++) row[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], row[j - 1]);
    prev = row;
  }
  return prev[b.length];
}

test("the diff turns the old lines into the new ones, keeping as many lines as possible", () => {
  const random = rng(7);
  for (let round = 0; round < 400; round++) {
    // Few distinct lines, so there are repeats to align.
    const pick = () => "abcde"[Math.floor(random() * 5)];
    const a = Array.from({ length: Math.floor(random() * 25) }, pick);
    const b = [...a];
    for (let edits = Math.floor(random() * 8); edits > 0; edits--) {
      const at = Math.floor(random() * (b.length + 1));
      if (random() < 0.5 && b.length) b.splice(Math.min(at, b.length - 1), 1);
      else b.splice(at, 0, pick());
    }
    const runs = lineRuns(a, b);
    const replay = [];
    let i = 0;
    let j = 0;
    for (const r of runs) {
      assert.equal(r.a0 - i, r.b0 - j, "equal stretches line up");
      replay.push(...a.slice(i, r.a0), ...b.slice(r.b0, r.b1));
      assert.ok(r.a1 > r.a0 || r.b1 > r.b0, "no empty runs");
      i = r.a1;
      j = r.b1;
    }
    replay.push(...a.slice(i));
    assert.deepEqual(replay, b, `round ${round}: ${a.join("")} -> ${b.join("")}`);
    const kept = a.length - runs.reduce((n, r) => n + r.a1 - r.a0, 0);
    assert.equal(kept, lcsLength(a, b), `round ${round}: as many lines kept as the longest common subsequence`);

    // Each editor line maps where the runs say, with or without the shortcut for unchanged ends.
    const at = (line) => mapLineRange(text(...a), text(...b), line);
    let r = 0;
    for (let n = 0; n < b.length; n++) {
      while (r < runs.length && runs[r].b1 <= n) r++;
      const run = runs[r];
      let want;
      if (run && run.b0 <= n) want = run.a1 > run.a0 ? { start: run.a0 + 1, end: run.a1 } : null;
      else {
        const old = n + (r ? runs[r - 1].a1 - runs[r - 1].b1 : 0);
        assert.equal(a[old], b[n]);
        want = { start: old + 1, end: old + 1 };
      }
      assert.deepEqual(at(n + 1), a.length ? want : null, `round ${round}, line ${n + 1}`);
    }
  }
});
