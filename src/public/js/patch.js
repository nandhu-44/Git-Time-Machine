// Reading unified diffs: hunks and lines with their numbers, and which part of a changed line changed.
// No DOM, so node:test covers it directly (test/diff.test.js); diff.js renders the result.

/**
 * A one-file unified diff as hunks: { header, section, lines }, each line { t, text, o?, n? } where t is
 * " ", "+", "-" or "\" (a "No newline at end of file" note), o the old line number and n the new one.
 * `binary` is true for git's "Binary files … differ" (or a binary patch).
 */
export function parsePatch(text) {
  const hunks = [];
  let binary = false;
  let hunk = null;
  let o = 0;
  let n = 0;
  for (const line of text.split("\n")) {
    if (line.startsWith("@@")) {
      const m = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/);
      if (!m) continue;
      o = Number(m[1]);
      n = Number(m[2]);
      hunk = { header: line, section: m[3], lines: [] };
      hunks.push(hunk);
    } else if (!hunk) {
      if (line.startsWith("Binary files") || line === "GIT binary patch") binary = true;
    } else if (line.startsWith("+")) {
      hunk.lines.push({ t: "+", text: line.slice(1), n: n++ });
    } else if (line.startsWith("-")) {
      hunk.lines.push({ t: "-", text: line.slice(1), o: o++ });
    } else if (line.startsWith(" ")) {
      hunk.lines.push({ t: " ", text: line.slice(1), o: o++, n: n++ });
    } else if (line.startsWith("\\")) {
      hunk.lines.push({ t: "\\", text: line.slice(2) });
    }
  }
  return { hunks, binary };
}

/**
 * Where line `line` of a diff's new side was on its old side, for "before this change" in blame:
 * { line, changed }. Lines outside the hunks only shift; a line a hunk changed maps to the line it
 * replaced (the k-th added line to the k-th removed one, or the last of them), and an added line with
 * nothing removed maps to the line above where it was inserted. Hunk headers are enough, so a diff
 * without context (-U0) will do.
 */
export function lineBefore(patch, line) {
  let shift = 0; // old minus new, for lines after the hunks so far
  for (const m of String(patch ?? "").matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)) {
    const os = Number(m[1]);
    const oc = m[2] === undefined ? 1 : Number(m[2]);
    const ns = Number(m[3]);
    const nc = m[4] === undefined ? 1 : Number(m[4]);
    // With a count of 0 the start is the line before the hunk, not its first line.
    const newFirst = nc ? ns : ns + 1;
    if (line < newFirst) break;
    if (nc && line < ns + nc) {
      if (!oc) return { line: Math.max(1, os), changed: true };
      return { line: os + Math.min(line - ns, oc - 1), changed: true };
    }
    shift = (oc ? os + oc : os + 1) - (nc ? ns + nc : ns + 1);
  }
  return { line: Math.max(1, line + shift), changed: false };
}

// Words (in any script, accents included), runs of spaces, or single other characters. Whole
// characters only: two emoji sharing their first UTF-16 unit used to get the highlight between the
// two halves of a character, which showed as two broken glyphs, and accented words were cut where
// ASCII-only \w ended.
const TOKEN = /[\p{L}\p{M}\p{N}_]+|\s+|[^\p{L}\p{M}\p{N}_\s]/gu;

/**
 * The changed middle of a removed/added line pair, by tokens in common at the start and end, as
 * [{ start, end, cls: "del" }, { start, end, cls: "ins" }] character ranges (null where nothing to
 * mark). Long lines, and lines that are mostly different, get no marks.
 */
export function wordDiffRanges(a, b) {
  if (a.length > 400 || b.length > 400) return [null, null];
  const ta = a.match(TOKEN) || [];
  const tb = b.match(TOKEN) || [];
  let p = 0;
  while (p < ta.length && p < tb.length && ta[p] === tb[p]) p++;
  let s = 0;
  while (s < ta.length - p && s < tb.length - p && ta[ta.length - 1 - s] === tb[tb.length - 1 - s]) s++;
  const changedA = ta.length - p - s;
  const changedB = tb.length - p - s;
  // Mostly-different lines read better without highlights.
  if (changedA > ta.length * 0.7 && changedB > tb.length * 0.7) return [null, null];
  const range = (t, cls) => {
    const start = t.slice(0, p).join("").length;
    const len = t.slice(p, t.length - s).join("").length;
    return len ? { start, end: start + len, cls } : null;
  };
  return [range(ta, "del"), range(tb, "ins")];
}

/**
 * Word-diff marks for a hunk's lines (the first `maxLen` of them): each run of removed lines is paired,
 * line by line, with the added lines right after it.
 */
export function computeMarks(lines, maxLen) {
  const marks = new Array(Math.min(lines.length, maxLen)).fill(null);
  for (let i = 0; i < lines.length && i < maxLen; ) {
    if (lines[i].t !== "-") {
      i++;
      continue;
    }
    let j = i;
    while (j < lines.length && lines[j].t === "-") j++;
    let k = j;
    while (k < lines.length && lines[k].t === "+") k++;
    const pairs = Math.min(j - i, k - j);
    for (let x = 0; x < pairs; x++) {
      if (i + x >= maxLen && j + x >= maxLen) break;
      const [d, a] = wordDiffRanges(lines[i + x].text, lines[j + x].text);
      if (i + x < maxLen) marks[i + x] = d;
      if (j + x < maxLen) marks[j + x] = a;
    }
    i = k;
  }
  return marks;
}
