// Line history: the commits that changed some lines of a file, newest first, each with a diff of just
// those lines (git log -L). Opened from the file viewer (click line numbers) or from VS Code.

import { api, html, raw, $, $$, avatar, relTime, fullDate, short, plural, icons, storage, loading, errorBox, empty } from "./ui.js";
import { renderPatch } from "./diff.js";
import { decodePart } from "./route.js";

const PAGE = 30;
const ENTRY_LINES = 400; // diff rows shown per commit before "Show all lines"

const enc = (p) => p.split("/").map(encodeURIComponent).join("/");

/** "12" or "12-18" (either way round) as { start, end }, or null. */
export function parseLineRange(s) {
  const m = /^(\d{1,9})(?:-(\d{1,9}))?$/.exec(String(s ?? "").trim());
  if (!m) return null;
  const a = Number(m[1]);
  const b = m[2] === undefined ? a : Number(m[2]);
  if (a < 1 || b < 1) return null;
  return a <= b ? { start: a, end: b } : { start: b, end: a };
}

export const formatLineRange = ({ start, end = start }) => (start === end ? `${start}` : `${start}-${end}`);

/** "line 12" or "lines 12–18". */
export const lineRangeLabel = ({ start, end = start }) => (start === end ? `line ${start}` : `lines ${start}–${end}`);

/**
 * The route to the history of some lines of a file at a revision. `local` is where the same lines are in
 * the editor, when uncommitted changes have moved them (VS Code). `fn` names the function the lines are
 * (like "load()" or "class Repo"), for the page's title.
 */
export function linesHash({ rev, path, start, end = start, local = null, fn = null }) {
  const q = `lines=${formatLineRange({ start, end })}${local ? `&local=${formatLineRange(local)}` : ""}${fn ? `&fn=${encodeURIComponent(fn)}` : ""}`;
  return `#/lines/${encodeURIComponent(rev)}/${enc(path)}?${q}`;
}

/** A function label from a route: shown as text, but kept short and on one line. */
const functionLabel = (s) => (s && s.length <= 120 && !/[\r\n]/.test(s) ? s : null);

/** The route to a file at a commit, with some of its lines picked, and blame shown with `blame`. */
export function fileLinesHash(rev, path, range = null, { blame = false } = {}) {
  const q = [range ? `lines=${formatLineRange(range)}` : "", blame ? "blame=1" : ""].filter(Boolean).join("&");
  return `#/commit/${encodeURIComponent(rev)}/files/${enc(path)}${q ? `?${q}` : ""}`;
}

/** The line history a "#/lines/<rev>/<path>?lines=a-b" route asks for (see splitHash), or null. */
export function linesRoute(rest, params) {
  const [rev, ...parts] = rest;
  const range = parseLineRange(params.get("lines"));
  const path = parts.map(decodePart).join("/");
  if (!rev || !path || !range) return null;
  return { rev: decodePart(rev), path, ...range, local: parseLineRange(params.get("local")), fn: functionLabel(params.get("fn")) };
}

/** The lines a diff's new side covers ("@@ -a,b +c,d @@"), to show them in that commit's copy of the file. */
export function newSideRange(patch) {
  let start = Infinity;
  let end = -Infinity;
  for (const m of String(patch ?? "").matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const first = Number(m[1]);
    const count = m[2] === undefined ? 1 : Number(m[2]);
    if (!count) continue; // nothing of the range is left on this side
    start = Math.min(start, first);
    end = Math.max(end, first + count - 1);
  }
  return start === Infinity ? null : { start, end };
}

export function createLines(app) {
  const el = document.createElement("div");
  el.className = "lines page";

  let spec = null; // { rev, path, start, end, local }
  let st = null; // { rev, commits, done, busy, error }
  let gen = 0; // request generation, to drop stale responses
  let focus = -1; // the commit picked with j / k
  let scrollTop = 0;
  const expanded = new Set(); // commits showing all of their diff

  const sameRange = (a, b) => Boolean(a && b && a.rev === b.rev && a.path === b.path && a.start === b.start && a.end === b.end);
  const range = () => ({ start: spec.start, end: spec.end });

  function load(next) {
    if (!next) {
      spec = st = null;
      gen++;
      el.innerHTML = String(html`<div class="page-head"><h1>Line history</h1></div>
        ${empty("Pick some lines first", "Open a file in a commit's Files tab and click a line number, or shift-click a second one for a range.")}`);
      return;
    }
    // Coming back (from a commit, with Back) to the same lines keeps what's loaded and where you were.
    if (sameRange(spec, next) && st && !st.error) {
      spec = next;
      drawHead();
      return;
    }
    spec = next;
    gen++;
    st = { rev: null, commits: [], done: false, busy: false, error: null };
    focus = -1;
    scrollTop = 0;
    expanded.clear();
    el.innerHTML = `<div class="page-head lines-head"></div><div class="lines-list" role="list"></div><div class="lines-status"></div>`;
    el.scrollTop = 0;
    drawHead();
    more();
  }

  async function more() {
    if (!st || st.busy || st.done) return;
    st.busy = true;
    st.error = null;
    const my = gen;
    drawStatus();
    try {
      const res = await api("lines", { rev: spec.rev, path: spec.path, start: spec.start, end: spec.end, skip: st.commits.length, limit: PAGE });
      if (my !== gen) return;
      const from = st.commits.length;
      st.rev = res.rev;
      st.commits.push(...res.commits);
      st.done = res.done;
      $(".lines-list", el).insertAdjacentHTML("beforeend", res.commits.map((c, i) => String(entry(c, from + i))).join(""));
    } catch (err) {
      if (my !== gen) return;
      st.error = err;
    } finally {
      if (my === gen) st.busy = false;
    }
    if (my !== gen) return;
    drawHead();
    drawStatus();
  }

  // ---------------------------------------------------------------- rendering

  function drawHead() {
    const head = $(".lines-head", el);
    if (!head) return;
    const r = range();
    const rev = st.rev || spec.rev;
    const count = st.commits.length;
    const split = storage.get("split", false);
    const local = spec.local && (spec.local.start !== r.start || spec.local.end !== r.end) ? spec.local : null;
    head.innerHTML = String(html`
      <a class="lines-back" href="${fileLinesHash(rev, spec.path, r)}" title="Back to the file (Esc)">${raw(icons.file)}<span>${spec.path}</span></a>
      <h1>History of ${spec.fn ? html`<code class="lines-fn">${spec.fn}</code>` : lineRangeLabel(r)}</h1>
      <p class="muted">${spec.fn ? `${lineRangeLabel(r).replace(/^l/, "L")} in` : "In"} <code>${spec.path}</code> at <a class="sha-link" href="#/commit/${rev}" title="${rev}">${rev === app.repo.head ? "HEAD" : short(rev)}</a>${
        count ? html` · ${st.done ? "" : "at least "}${plural(count, "commit")} changed ${spec.fn || r.start === r.end ? "it" : "them"}` : ""
      }</p>
      ${local ? html`<p class="lines-note small">In your editor these are ${lineRangeLabel(local)}. Your uncommitted changes moved them: in the last commit they're ${lineRangeLabel(r)}, where this history starts.</p>` : ""}
      ${count ? html`<div class="changes-bar"><span class="spacer"></span><div class="seg" role="group" aria-label="Diff layout">
          <button data-act="layout" data-split="0" aria-pressed="${!split}">Unified</button>
          <button data-act="layout" data-split="1" aria-pressed="${split}">Split</button>
        </div></div>` : ""}`);
  }

  function where(c) {
    if (c.oldPath) return html` · renamed from <code>${c.oldPath}</code>`;
    if (c.path && c.path !== spec.path) return html` · in <code>${c.path}</code>`;
    return "";
  }

  function entry(c, i) {
    const lines = newSideRange(c.patch);
    const merge = !c.patch && c.parents.length > 1;
    return html`<article class="lh-entry${i === focus ? " focused" : ""}" data-i="${i}" role="listitem">
      <header class="lh-head">
        ${avatar(c.author, c.email, 24)}
        <div class="lh-title">
          <a class="lh-subject" href="#/commit/${c.hash}">${c.subject || "(no message)"}</a>
          <div class="muted small"><strong>${c.author}</strong> · <span title="${fullDate(c.date)}">${relTime(c.date)}</span>${where(c)}</div>
        </div>
        <span class="spacer"></span>
        ${lines && c.path ? html`<a class="btn btn-sm btn-ghost" href="${fileLinesHash(c.hash, c.path, lines)}" title="These lines in the file as this commit left it">View in file</a>` : ""}
        <a class="sha-link" href="#/commit/${c.hash}" title="${c.hash}">${short(c.hash)}</a>
      </header>
      ${c.patch ? html`<div class="lh-diff">${raw(diff(c, i))}</div>` : html`<p class="lh-note muted small">${merge ? "A merge: it joins changes made to these lines on different branches. Their own commits show what changed." : "No change to show."}</p>`}
    </article>`;
  }

  function diff(c, i) {
    return renderPatch(c.patch, { split: storage.get("split", false), limit: expanded.has(i) ? Infinity : ENTRY_LINES, path: c.path || spec.path });
  }

  function drawStatus() {
    const box = $(".lines-status", el);
    if (!box) return;
    const one = spec.start === spec.end;
    const what = spec.fn ? (spec.fn.startsWith("class ") ? "this class" : "this function") : one ? "this line" : "these lines";
    if (st.error) box.innerHTML = String(html`${errorBox(st.error)}<p><button class="btn btn-sm" data-act="retry">Try again</button></p>`);
    else if (st.busy) box.innerHTML = String(loading(st.commits.length ? "Loading older changes" : "Following the lines back through history"));
    else if (!st.commits.length) box.innerHTML = String(empty("No history", `No commit changed ${what}.`));
    else if (!st.done) box.innerHTML = `<button class="btn" data-act="more">Load older changes</button>`;
    else box.innerHTML = String(html`<p class="lines-end muted small">That's every commit that changed ${what}. The oldest, at the bottom, is where ${spec.fn || one ? "it" : "they"} first appeared.</p>`);
  }

  function redrawDiffs() {
    for (const art of $$(".lh-entry", el)) {
      const i = Number(art.dataset.i);
      const box = $(".lh-diff", art);
      if (box) box.innerHTML = diff(st.commits[i], i);
    }
  }

  function setFocus(i) {
    if (!st || !st.commits.length) return;
    focus = Math.max(0, Math.min(st.commits.length - 1, i));
    for (const art of $$(".lh-entry", el)) art.classList.toggle("focused", Number(art.dataset.i) === focus);
    $(`.lh-entry[data-i="${focus}"]`, el)?.scrollIntoView({ block: "nearest" });
  }

  // ---------------------------------------------------------------- events

  el.addEventListener("click", (e) => {
    const t = e.target.closest("[data-act]");
    if (!t) return;
    switch (t.dataset.act) {
      case "more":
      case "retry":
        return more();
      case "layout": {
        const next = t.dataset.split === "1";
        if (next === storage.get("split", false)) return;
        storage.set("split", next);
        for (const b of $$('[data-act="layout"]', el)) b.setAttribute("aria-pressed", String((b.dataset.split === "1") === next));
        return redrawDiffs();
      }
      case "all-lines": {
        const art = t.closest(".lh-entry");
        if (!art) return;
        const i = Number(art.dataset.i);
        expanded.add(i);
        $(".lh-diff", art).innerHTML = diff(st.commits[i], i);
        return;
      }
    }
  });

  return {
    el,
    load,
    hide() {
      scrollTop = el.scrollTop;
    },
    show() {
      requestAnimationFrame(() => (el.scrollTop = scrollTop));
    },
    /** Esc: back to the file, with the lines still picked. */
    back() {
      if (!spec) return app.navigate("#/");
      app.navigate(fileLinesHash(st?.rev || spec.rev, spec.path, range()));
    },
    onKey(e) {
      if (!st) return;
      if (e.key === "j" || e.key === "ArrowDown") {
        if (e.key === "ArrowDown" && focus === -1) return; // let the page scroll until j picks a commit
        e.preventDefault();
        setFocus(focus + 1);
      } else if (e.key === "k" || e.key === "ArrowUp") {
        if (e.key === "ArrowUp" && focus === -1) return;
        e.preventDefault();
        setFocus(focus - 1);
      } else if (e.key === "Enter" && focus >= 0) {
        e.preventDefault();
        app.navigate(`#/commit/${st.commits[focus].hash}`);
      }
    },
  };
}
