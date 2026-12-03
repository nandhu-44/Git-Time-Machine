// Changed-file list with lazily loaded, unified or side-by-side diffs.

import { api, html, raw, esc, icons, plural, storage, $, $$, loading, errorBox, WORKTREE, INDEX } from "./ui.js";
import { detectLanguage, highlightLine } from "./highlight.js";

const STATUS = {
  A: ["added", "Added"],
  D: ["deleted", "Deleted"],
  M: ["modified", "Modified"],
  R: ["renamed", "Renamed"],
  C: ["copied", "Copied"],
  T: ["modified", "Type changed"],
  "?": ["untracked", "Untracked"],
};

const MAX_LINES = 2500;

// ------------------------------------------------------------------ parsing

function parsePatch(text) {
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

// ------------------------------------------------------------------ word diff

const TOKEN = /\w+|\s+|[^\w\s]/g;

/** Find the changed middle character range of a removed/added line pair (token prefix/suffix). */
function wordDiffRanges(a, b) {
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

/** Pair runs of removed lines with the added lines that follow them and compute word-diff marks. */
function computeMarks(lines, maxLen) {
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

// ------------------------------------------------------------------ rendering

function hunkRow(h, cols) {
  return `<tr class="hunk"><td class="ln" colspan="${cols - 1}"></td><td class="code">${esc(h.header.replace(/ @@.*$/, " @@"))}<span class="section">${esc(h.section)}</span></td></tr>`;
}

function renderUnified(hunks, limit, lang) {
  let rows = "";
  let count = 0;
  for (const h of hunks) {
    rows += hunkRow(h, 3);
    const remaining = limit - count;
    const marks = computeMarks(h.lines, remaining);
    let oldState = null;
    let newState = null;
    for (let i = 0; i < h.lines.length; i++) {
      if (count++ >= limit) return { rows, cut: true };
      const l = h.lines[i];
      if (l.t === "\\") {
        rows += `<tr class="note"><td class="ln"></td><td class="ln"></td><td class="code">${esc(l.text)}</td></tr>`;
        continue;
      }
      let rendered;
      if (l.t === "-") {
        const res = highlightLine(l.text, lang, oldState, marks[i]);
        rendered = res.html;
        oldState = res.state;
      } else if (l.t === "+") {
        const res = highlightLine(l.text, lang, newState, marks[i]);
        rendered = res.html;
        newState = res.state;
      } else {
        const res = highlightLine(l.text, lang, newState);
        rendered = res.html;
        oldState = res.state;
        newState = res.state;
      }
      const cls = l.t === "+" ? "add" : l.t === "-" ? "del" : "ctx";
      rows += `<tr class="${cls}"><td class="ln" data-n="${l.o ?? ""}"></td><td class="ln" data-n="${l.n ?? ""}"></td><td class="code"><span class="sign">${l.t === " " ? " " : l.t}</span>${rendered}</td></tr>`;
    }
  }
  return { rows, cut: false };
}

function renderSplit(hunks, limit, lang) {
  let rows = "";
  let count = 0;
  const cell = (l, side, lineHtml) => {
    if (!l) return `<td class="ln blank"></td><td class="code blank"></td>`;
    const cls = l.t === "+" ? "add" : l.t === "-" ? "del" : "ctx";
    const num = side === "old" ? l.o : l.n;
    return `<td class="ln ${cls}" data-n="${num ?? ""}"></td><td class="code ${cls}">${lineHtml}</td>`;
  };
  for (const h of hunks) {
    rows += `<tr class="hunk"><td class="ln"></td><td class="code" colspan="3">${esc(h.header.replace(/ @@.*$/, " @@"))}<span class="section">${esc(h.section)}</span></td></tr>`;
    const lines = h.lines.filter((l) => l.t !== "\\");
    let oldState = null;
    let newState = null;
    for (let i = 0; i < lines.length; ) {
      if (count >= limit) return { rows, cut: true };
      const l = lines[i];
      if (l.t === " ") {
        const res = highlightLine(l.text, lang, newState);
        oldState = res.state;
        newState = res.state;
        rows += `<tr>${cell(l, "old", res.html)}${cell(l, "new", res.html)}</tr>`;
        i++;
        count++;
        continue;
      }
      let j = i;
      while (j < lines.length && lines[j].t === "-") j++;
      let k = j;
      while (k < lines.length && lines[k].t === "+") k++;
      const dels = lines.slice(i, j);
      const adds = lines.slice(j, k);
      const total = Math.max(dels.length, adds.length);
      for (let x = 0; x < total; x++) {
        if (count >= limit) return { rows, cut: true };
        const d = dels[x];
        const a = adds[x];
        const [dMark, aMark] = d && a ? wordDiffRanges(d.text, a.text) : [null, null];
        let dHtml = "";
        let aHtml = "";
        if (d) {
          const res = highlightLine(d.text, lang, oldState, dMark);
          dHtml = res.html;
          oldState = res.state;
        }
        if (a) {
          const res = highlightLine(a.text, lang, newState, aMark);
          aHtml = res.html;
          newState = res.state;
        }
        rows += `<tr>${cell(d, "old", dHtml)}${cell(a, "new", aHtml)}</tr>`;
        count++;
      }
      i = k;
    }
  }
  return { rows, cut: false };
}

export function renderPatch(text, { split = false, limit = MAX_LINES, path = "" } = {}) {
  const { hunks, binary } = parsePatch(text);
  if (binary) return `<div class="diff-note">Binary file changed</div>`;
  if (!hunks.length) return `<div class="diff-note">No content changes (mode change, rename or whitespace only)</div>`;
  const lang = detectLanguage(path);
  const { rows, cut } = split ? renderSplit(hunks, limit, lang) : renderUnified(hunks, limit, lang);
  return (
    `<table class="diff ${split ? "split" : "unified"}"><colgroup>${split ? '<col class="c-ln"><col><col class="c-ln"><col>' : '<col class="c-ln"><col class="c-ln"><col>'}</colgroup><tbody>${rows}</tbody></table>` +
    (cut ? `<div class="diff-note"><button class="btn btn-sm" data-act="all-lines">Show all lines</button></div>` : "")
  );
}

// ------------------------------------------------------------------ file list

function splitPath(p) {
  const i = p.lastIndexOf("/");
  return i === -1 ? ["", p] : [p.slice(0, i + 1), p.slice(i + 1)];
}

function statBar(a, d) {
  const total = a + d;
  if (!total) return "";
  const blocks = 5;
  const add = Math.round((a / total) * blocks);
  let s = "";
  for (let i = 0; i < blocks; i++) s += `<i class="${i < add ? "a" : "d"}"></i>`;
  return `<span class="statbar" aria-hidden="true">${s}</span>`;
}

function fileHeader(f) {
  const [cls, label] = STATUS[f.status] || STATUS.M;
  const [dir, name] = splitPath(f.path);
  return html`<button class="file-head" data-act="toggle" aria-expanded="false">
    ${raw(icons.chevron)}
    <span class="status status-${cls}" title="${label}${f.similarity !== undefined && f.status === "R" ? ` (${f.similarity}% similar)` : ""}">${f.status === "?" ? "U" : f.status}</span>
    <span class="path" title="${f.oldPath ? `${f.oldPath} → ${f.path}` : f.path}">${f.oldPath ? html`<span class="old">${f.oldPath}</span><span class="arrow">→</span>` : ""}<span class="dir">${dir}</span><span class="name">${name}</span></span>
    <span class="nums">${f.binary ? html`<span class="bin">binary</span>` : html`${f.additions ? html`<span class="a">+${f.additions}</span>` : ""}${f.deletions ? html`<span class="d">−${f.deletions}</span>` : ""}`}${raw(statBar(f.additions, f.deletions))}</span>
  </button>`;
}

/**
 * Mount a changed-files view.
 * opts: { from, to, onOpenFile(path, rev), onFileHistory(path), note }
 */
export async function mountChanges(el, opts) {
  const state = {
    split: storage.get("split", false),
    ws: storage.get("ignore-ws", false),
    data: null,
  };
  const { from = "", to } = opts;

  let gen = 0;

  function summaryHtml(files, additions, deletions) {
    return html`${plural(files.length, "file")} changed
      ${additions ? html`<span class="a">+${additions.toLocaleString()}</span>` : ""}
      ${deletions ? html`<span class="d">−${deletions.toLocaleString()}</span>` : ""}`;
  }

  async function load({ preserve = false } = {}) {
    const my = ++gen;
    const openPaths = preserve
      ? new Set(
          $$(".file.open", el)
            .map((s) => state.data?.files[Number(s.dataset.i)]?.path)
            .filter(Boolean),
        )
      : null;
    if (!preserve) el.innerHTML = String(loading("Loading changes"));
    try {
      const data = await api("files", { from, to, ws: state.ws });
      if (my !== gen) return;
      state.data = data;
    } catch (err) {
      if (my !== gen) return;
      const box = preserve ? $(".files", el) : null;
      if (box) box.innerHTML = String(errorBox(err));
      else el.innerHTML = String(errorBox(err));
      return;
    }
    draw({ preserve, openPaths });
  }

  function draw({ preserve = false, openPaths = null } = {}) {
    const { files, additions, deletions } = state.data;
    const emptyMsg = String(html`<div class="empty"><strong>${opts.emptyTitle || "No changes"}</strong><span>${state.ws ? "Only whitespace differs." : opts.emptyDetail || "Both sides have identical trees."}</span></div>`);
    if (!files.length && !preserve && !state.ws) {
      el.innerHTML = emptyMsg;
      return;
    }
    if (preserve && $(".changes-bar", el)) {
      $(".summary", el).innerHTML = String(summaryHtml(files, additions, deletions));
      const box = $(".files", el);
      box.innerHTML = files.length
        ? files.map((f, i) => String(html`<section class="file" data-i="${i}">${fileHeader(f)}<div class="file-body" hidden></div></section>`)).join("")
        : emptyMsg;
      const expandBtn = $('[data-act="expand-all"]', el);
      if (expandBtn) expandBtn.textContent = "Expand all";
    } else {
      el.innerHTML = String(html`
        <div class="changes-bar">
          <span class="summary">${summaryHtml(files, additions, deletions)}</span>
          ${opts.note ? html`<span class="muted small">${opts.note}</span>` : ""}
          <span class="spacer"></span>
          <div class="seg" role="group" aria-label="Diff layout">
            <button data-act="layout" data-split="0" aria-pressed="${!state.split}">Unified</button>
            <button data-act="layout" data-split="1" aria-pressed="${state.split}">Split</button>
          </div>
          <label class="check" title="Ignore whitespace changes"><input type="checkbox" data-act="ws" ${state.ws ? "checked" : ""}> Hide whitespace</label>
          <button class="btn btn-sm btn-ghost" data-act="expand-all">Expand all</button>
        </div>
        <div class="files">${
          files.length
            ? files.map((f, i) => html`<section class="file" data-i="${i}">${fileHeader(f)}<div class="file-body" hidden></div></section>`)
            : raw(emptyMsg)
        }</div>`);
    }

    if (!files.length) return;
    if (openPaths) {
      $$(".file", el).forEach((sec) => {
        if (openPaths.has(files[Number(sec.dataset.i)].path)) toggle(sec, true);
      });
    } else {
      // Open small change sets right away.
      const total = additions + deletions;
      const auto = files.length <= 8 && total <= 600 ? files.length : files.length <= 30 ? 1 : 0;
      $$(".file", el).slice(0, auto).forEach((sec) => toggle(sec, true));
    }
    syncExpandBtn();
  }

  function syncExpandBtn() {
    const btn = $('[data-act="expand-all"]', el);
    if (!btn) return;
    const secs = $$(".file", el);
    btn.textContent = secs.length && secs.every((s) => s.classList.contains("open")) ? "Collapse all" : "Expand all";
  }

  async function toggle(sec, open) {
    const body = $(".file-body", sec);
    const head = $(".file-head", sec);
    const willOpen = open ?? body.hidden;
    body.hidden = !willOpen;
    head.setAttribute("aria-expanded", String(willOpen));
    sec.classList.toggle("open", willOpen);
    syncExpandBtn();
    if (willOpen && !body.dataset.loaded) await loadPatch(sec);
  }

  async function loadPatch(sec, { full = false } = {}) {
    const f = state.data.files[Number(sec.dataset.i)];
    const body = $(".file-body", sec);
    body.dataset.loaded = "1";
    body.innerHTML = String(loading());
    try {
      sec._res = await api("patch", { from, to, path: f.path, oldPath: f.oldPath, ws: state.ws, context: full ? 100000 : undefined });
      sec._full = full;
      sec._all = false;
      paint(sec);
    } catch (err) {
      body.innerHTML = String(errorBox(err));
    }
  }

  function paint(sec) {
    const f = state.data.files[Number(sec.dataset.i)];
    const res = sec._res;
    const tools = html`<div class="file-tools">
        ${to !== WORKTREE && to !== INDEX && f.status !== "D" && opts.onOpenFile ? html`<button class="btn btn-sm btn-ghost" data-act="open-file">View file</button>` : ""}
        ${globalThis.gitTmBridge?.openDiff ? html`<button class="btn btn-sm btn-ghost" data-act="open-diff" title="Open this change in VS Code's diff editor">${raw(icons.compare)} Open diff</button>` : ""}
        ${f.status !== "D" && globalThis.gitTmBridge?.openFile ? html`<button class="btn btn-sm btn-ghost" data-act="open-editor" title="Open current file in VS Code">${raw(icons.external)} Open in Editor</button>` : ""}
        ${opts.onFileHistory ? html`<button class="btn btn-sm btn-ghost" data-act="file-history">${raw(icons.history)} History</button>` : ""}
        ${f.binary ? "" : html`<button class="btn btn-sm btn-ghost" data-act="full" aria-pressed="${sec._full}">${sec._full ? "Show changes only" : "Show full file"}</button>`}
      </div>`;
    $(".file-body", sec).innerHTML =
      String(tools) +
      renderPatch(res.patch, { split: state.split, limit: sec._all ? Infinity : MAX_LINES, path: f.path }) +
      (res.truncated ? `<div class="diff-note">Diff truncated (too large to display)</div>` : "");
  }

  el.onclick = async (e) => {
    const t = e.target.closest("[data-act]");
    if (!t || !el.contains(t)) return;
    const sec = t.closest(".file");
    const f = sec ? state.data.files[Number(sec.dataset.i)] : null;
    switch (t.dataset.act) {
      case "toggle":
        return toggle(sec);
      case "layout": {
        const next = t.dataset.split === "1";
        if (next === state.split) return;
        state.split = next;
        storage.set("split", state.split);
        $$("[data-act=layout]", el).forEach((b) => b.setAttribute("aria-pressed", String(b === t)));
        for (const s of $$(".file", el)) if (s._res) paint(s);
        return;
      }
      case "expand-all": {
        const secs = $$(".file", el);
        const anyClosed = secs.some((s) => !s.classList.contains("open"));
        t.textContent = anyClosed ? "Collapse all" : "Expand all";
        for (const s of secs) toggle(s, anyClosed);
        return;
      }
      case "full":
        return loadPatch(sec, { full: !sec._full });
      case "all-lines":
        sec._all = true;
        return paint(sec);
      case "open-file":
        return opts.onOpenFile(f.path, to);
      case "open-editor":
        return globalThis.gitTmBridge?.openFile(f.path);
      case "open-diff":
        // The original endpoints: "" (a root commit's parent) must stay empty, not become the empty-tree id.
        return globalThis.gitTmBridge?.openDiff({ from, to, path: f.path, oldPath: f.oldPath, status: f.status });
      case "file-history":
        return opts.onFileHistory(f.path);
    }
  };
  el.onchange = (e) => {
    if (e.target.dataset.act === "ws") {
      state.ws = e.target.checked;
      storage.set("ignore-ws", state.ws);
      load({ preserve: true });
    }
  };

  await load();
}
