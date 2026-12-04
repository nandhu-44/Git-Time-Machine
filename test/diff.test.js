// Reading and rendering unified diffs: parsePatch, word diffs (src/public/js/patch.js) and renderPatch.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { parsePatch, wordDiffRanges, computeMarks } from "../src/public/js/patch.js";
import { renderPatch } from "../src/public/js/diff.js";

let dir;
const git = (...args) =>
  execFileSync("git", args, {
    cwd: dir,
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_GLOBAL: path.join(dir, ".none"), GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "Ada", GIT_AUTHOR_EMAIL: "ada@example.com", GIT_COMMITTER_NAME: "Ada", GIT_COMMITTER_EMAIL: "ada@example.com" },
  });

before(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "git-tm-diff-"));
  git("init", "-q", "-b", "main");
});

after(() => rmSync(dir, { recursive: true, force: true }));

/** git's diff of two versions of a file, with `context` lines around each change. */
function diffOf(before, after, { context = 3, name = "f.txt" } = {}) {
  writeFileSync(path.join(dir, "old"), before);
  writeFileSync(path.join(dir, "new"), after);
  try {
    git("diff", "--no-index", `-U${context}`, "old", "new");
    return "";
  } catch (err) {
    return err.stdout.replaceAll("a/old", `a/${name}`).replaceAll("b/new", `b/${name}`); // exit code 1: they differ
  }
}

const SIMPLE = [
  "diff --git a/f.js b/f.js",
  "index 1111111..2222222 100644",
  "--- a/f.js",
  "+++ b/f.js",
  "@@ -1,3 +1,3 @@ function start()",
  " one",
  "-two",
  "+TWO",
  " three",
  "@@ -10 +10,2 @@",
  " ten",
  "+eleven",
  "",
].join("\n");

test("hunks come with their header, section and line numbers", () => {
  const { hunks, binary } = parsePatch(SIMPLE);
  assert.equal(binary, false);
  assert.equal(hunks.length, 2);
  assert.equal(hunks[0].header, "@@ -1,3 +1,3 @@ function start()");
  assert.equal(hunks[0].section, "function start()");
  assert.deepEqual(hunks[0].lines, [
    { t: " ", text: "one", o: 1, n: 1 },
    { t: "-", text: "two", o: 2 },
    { t: "+", text: "TWO", n: 2 },
    { t: " ", text: "three", o: 3, n: 3 },
  ]);
  // A header without counts ("@@ -10 +10,2 @@") starts at its line all the same.
  assert.equal(hunks[1].section, "");
  assert.deepEqual(hunks[1].lines, [
    { t: " ", text: "ten", o: 10, n: 10 },
    { t: "+", text: "eleven", n: 11 },
  ]);
});

test("lines that look like headers inside a hunk are content", () => {
  // A removed "-- note" line reads "--- note", an added "++ x" reads "+++ x", and "@@" can't start one.
  const { hunks } = parsePatch(["--- a/f", "+++ b/f", "@@ -1,2 +1,2 @@", "--- note", "+++ x", " diff --git a/b b/c", ""].join("\n"));
  assert.deepEqual(
    hunks[0].lines.map((l) => [l.t, l.text]),
    [
      ["-", "-- note"],
      ["+", "++ x"],
      [" ", "diff --git a/b b/c"],
    ],
  );
});

test("a missing newline at the end of the file is a note, not a line", () => {
  const patch = diffOf("a\nb", "a\nc");
  const lines = parsePatch(patch).hunks[0].lines;
  assert.deepEqual(
    lines.map((l) => l.t),
    [" ", "-", "\\", "+", "\\"],
  );
  assert.equal(lines[2].text, "No newline at end of file");
  assert.equal(lines.filter((l) => l.n !== undefined).length, 2, "notes have no line numbers");
});

test("with full context, a diff's lines give back both files", () => {
  const before = ["// header", "", "function a() {", "  return 1;", "}", "", "  indented", "\tTabbed", "same", "end"].join("\n") + "\n";
  const after = ["// header", "", "function a() {", "  return 2;", "  // and more", "}", "", "\tTabbed", "same", "", "end", "new last"].join("\n") + "\n";
  const { hunks } = parsePatch(diffOf(before, after, { context: 1000 }));
  assert.equal(hunks.length, 1);
  const lines = hunks[0].lines;
  const side = (t) => lines.filter((l) => l.t === " " || l.t === t);
  assert.equal(side("-").map((l) => `${l.text}\n`).join(""), before);
  assert.equal(side("+").map((l) => `${l.text}\n`).join(""), after);
  assert.deepEqual(side("-").map((l) => l.o), side("-").map((_, i) => i + 1), "old numbers count up from 1");
  assert.deepEqual(side("+").map((l) => l.n), side("+").map((_, i) => i + 1), "new numbers count up from 1");
});

test("binary files and changes without content have no hunks", () => {
  assert.equal(parsePatch("diff --git a/x.png b/x.png\nindex 1..2 100644\nBinary files a/x.png and b/x.png differ\n").binary, true);
  assert.equal(parsePatch("diff --git a/x.bin b/x.bin\nGIT binary patch\nliteral 3\nKcmZ?\n").binary, true);
  writeFileSync(path.join(dir, "img.bin"), Buffer.from([0, 1, 2, 3]));
  git("add", "img.bin");
  writeFileSync(path.join(dir, "img.bin"), Buffer.from([0, 1, 2, 4]));
  assert.equal(parsePatch(git("diff", "--", "img.bin")).binary, true, "git's own output for a binary file");

  const rename = "diff --git a/old.js b/new.js\nsimilarity index 100%\nrename from old.js\nrename to new.js\n";
  assert.deepEqual(parsePatch(rename), { hunks: [], binary: false });
  assert.deepEqual(parsePatch("diff --git a/run.sh b/run.sh\nold mode 100644\nnew mode 100755\n"), { hunks: [], binary: false });
  assert.deepEqual(parsePatch(""), { hunks: [], binary: false });
});

test("a renamed file with changes keeps its hunks", () => {
  const patch = ["diff --git a/old.js b/new.js", "similarity index 80%", "rename from old.js", "rename to new.js", "index 1..2 100644", "--- a/old.js", "+++ b/new.js", "@@ -4 +4 @@", "-x", "+y", ""].join("\n");
  assert.deepEqual(parsePatch(patch).hunks[0].lines, [
    { t: "-", text: "x", o: 4 },
    { t: "+", text: "y", n: 4 },
  ]);
});

// ------------------------------------------------------------------ word diff

/** The text each range of a pair covers. */
const marked = (a, b) => wordDiffRanges(a, b).map((r, i) => (r ? [a, b][i].slice(r.start, r.end) : null));

test("word diff marks the words that changed", () => {
  assert.deepEqual(marked("const total = price * 2;", "const total = price * qty;"), ["2", "qty"]);
  assert.deepEqual(wordDiffRanges("let a = 1;", "let a = 2;"), [
    { start: 8, end: 9, cls: "del" },
    { start: 8, end: 9, cls: "ins" },
  ]);
  assert.deepEqual(marked("call(a, b)", "call(a, x, b)"), [null, "x, "], "an insertion marks only the new side");
  assert.deepEqual(marked("call(a, x, b)", "call(a, b)"), ["x, ", null], "a deletion marks only the old side");
});

test("word diff leaves out lines with nothing in common, identical lines and long lines", () => {
  assert.deepEqual(wordDiffRanges("import fs from 'fs';", "return value * 2 + offset;"), [null, null]);
  assert.deepEqual(wordDiffRanges("same line", "same line"), [null, null]);
  assert.deepEqual(wordDiffRanges("x".repeat(401), "y".repeat(401)), [null, null]);
  assert.deepEqual(wordDiffRanges("", ""), [null, null]);
});

test("word diff never splits a character in two", () => {
  // 😀 and 😁 share their first UTF-16 unit; the mark must cover the whole emoji.
  assert.deepEqual(marked("say 😀 now", "say 😁 now"), ["😀", "😁"]);
  assert.deepEqual(marked("naïve café", "naïve cafés"), ["café", "cafés"], "accented words are whole words, like cafe and cafes");
  assert.deepEqual(marked("naive cafe", "naive cafes"), ["cafe", "cafes"]);
  assert.deepEqual(marked("const 名前 = 1;", "const 名前 = 2;"), ["1", "2"]);
});

test("marks pair each removed line with the added line in the same place", () => {
  const lines = [
    { t: " ", text: "keep" },
    { t: "-", text: "let a = 1;" },
    { t: "-", text: "let b = 2;" },
    { t: "+", text: "let a = 10;" },
    { t: "+", text: "let b = 20;" },
    { t: "+", text: "let c = 30;" },
    { t: " ", text: "keep" },
    { t: "+", text: "lonely" },
  ];
  const marks = computeMarks(lines, Infinity);
  assert.equal(marks.length, lines.length);
  assert.deepEqual(
    marks.map((m, i) => (m ? `${m.cls}:${lines[i].text.slice(m.start, m.end)}` : null)),
    [null, "del:1", "del:2", "ins:10", "ins:20", null, null, null],
  );
  assert.deepEqual(computeMarks(lines, 3), [null, "x", "x"].map((v, i) => (v ? marks[i] : null)), "only the first maxLen lines");
});

// ------------------------------------------------------------------ rendering

test("the unified view shows each line once with both line numbers", () => {
  const out = renderPatch(SIMPLE);
  assert.match(out, /^<table class="diff unified">/);
  assert.equal((out.match(/<tr class="hunk">/g) || []).length, 2);
  assert.equal((out.match(/<tr class="(add|del|ctx)">/g) || []).length, 6);
  assert.match(out, /<tr class="del"><td class="ln" data-n="2"><\/td><td class="ln" data-n=""><\/td>/);
  assert.match(out, /<tr class="add"><td class="ln" data-n=""><\/td><td class="ln" data-n="2"><\/td>/);
  assert.match(out, /<span class="section">function start\(\)<\/span>/);
});

test("the split view puts changed lines side by side", () => {
  const out = renderPatch(SIMPLE, { split: true });
  assert.match(out, /^<table class="diff split">/);
  // "two" and "TWO" share a row; "eleven" has nothing opposite it.
  assert.match(out, /<td class="ln del" data-n="2"><\/td><td class="code del">.*two.*<\/td><td class="ln add" data-n="2"><\/td><td class="code add">.*TWO/);
  assert.match(out, /<td class="ln blank"><\/td><td class="code blank"><\/td><td class="ln add" data-n="11"><\/td>/);
});

test("rendered diffs escape their text", () => {
  const patch = ["--- a/x.html", "+++ b/x.html", "@@ -1 +1 @@ <b>section</b>", "-<script>alert(1)</script>", '+<img src=x onerror="alert(2)">', ""].join("\n");
  for (const split of [false, true]) {
    const out = renderPatch(patch, { split, path: "x.html" });
    assert.doesNotMatch(out, /<script|<img|<b>/, split ? "split" : "unified");
    assert.match(out, /&lt;(<span class="tok-tag">)?script/, "shown as text");
  }
});

test("long diffs stop at the limit with a button for the rest", () => {
  const body = Array.from({ length: 20 }, (_, i) => `+line ${i}`).join("\n");
  const patch = `--- a/f\n+++ b/f\n@@ -0,0 +1,20 @@\n${body}\n`;
  for (const split of [false, true]) {
    const out = renderPatch(patch, { split, limit: 5 });
    assert.equal((out.match(/class="(add|code add)"/g) || []).length, 5);
    assert.match(out, /data-act="all-lines"/);
    assert.doesNotMatch(renderPatch(patch, { split }), /data-act="all-lines"/);
  }
});

test("binary files and changes without content get a note instead of a table", () => {
  assert.match(renderPatch("Binary files a/x and b/x differ\n"), /Binary file changed/);
  assert.match(renderPatch("diff --git a/a b/b\nrename from a\nrename to b\n"), /No content changes/);
});
