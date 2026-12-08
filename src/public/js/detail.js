// Commit detail pane: metadata, changed files, and a file browser with blame.

import { api, html, raw, esc, $, $$, avatar, refBadges, relTime, fullDate, short, bytes, plural, icons, copyText, toast, loading, errorBox, empty, shownEmail, WORKTREE, INDEX } from "./ui.js";
import { mountChanges } from "./diff.js";
import { lineBefore } from "./patch.js";
import { detectLanguage, highlightLine } from "./highlight.js";
import { openEdit } from "./edit.js";
import { openCommands } from "./commands.js";
import { formatLineRange, lineRangeLabel, linesHash, fileLinesHash } from "./lines.js";
import { enclosingFunction } from "./functions.js";

const enc = (p) => p.split("/").map(encodeURIComponent).join("/");

export function renderDetail(pane, app, hash, initial = {}) {
  let alive = true;
  let commit = null;
  let opts = { tab: "changes", path: "", parent: 0, lines: null, ...initial };
  let anchor = opts.lines?.start ?? null; // where a shift-click range starts
  let pickedFn = null; // the function around the picked lines, for "History of name()"
  const isWt = hash === WORKTREE;
  // A stash is a commit whose first parent is where it was made; show it as such.
  const stash = (app.repo.stashes || []).find((s) => s.hash === hash) || null;

  pane.innerHTML = String(loading("Loading commit"));
  pane.scrollTop = 0;

  api("commit", { rev: hash })
    .then((res) => {
      if (!alive) return;
      commit = res.commit;
      draw();
    })
    .catch((err) => {
      if (!alive) return;
      pane.innerHTML = String(html`<div class="detail-top"><span class="spacer"></span><a class="icon-btn" href="#/" aria-label="Close">${raw(icons.close)}</a></div>${errorBox(err)}`);
    });

  function link(tab, path = "") {
    return `#/commit/${commit.hash}${tab === "changes" ? "" : `/${tab}`}${path ? `/${enc(path)}` : ""}`;
  }

  /** The open file's address with what's shown in it (picked lines, blame), so Back and links keep them. */
  function fileHref() {
    const q = new URLSearchParams();
    if (opts.lines) q.set("lines", formatLineRange(opts.lines));
    if (opts.blame) q.set("blame", "1");
    const qs = q.toString();
    return link("files", opts.path) + (qs ? `?${qs}` : "");
  }

  function people() {
    const c = commit;
    if (isWt) return "";
    const sameCommitter = c.committer === c.author && c.committerEmail === c.email;
    return html`<div class="people">
      <div class="person">${avatar(c.author, c.email, 32)}
        <div><div class="who"><strong>${c.author}</strong>${shownEmail(c.email) ? html` <span class="muted">${c.email}</span>` : ""}</div>
        <div class="muted small" title="${fullDate(c.date)}">authored ${relTime(c.date)} · ${fullDate(c.date)}</div></div>
      </div>
      ${sameCommitter && Math.abs(c.commitDate - c.date) < 60 ? "" : html`<div class="person sub">${avatar(c.committer, c.committerEmail, 20)}
        <div class="muted small" title="${fullDate(c.commitDate)}">committed by <strong>${c.committer}</strong> ${relTime(c.commitDate)}</div></div>`}
    </div>`;
  }

  function draw() {
    const c = commit;
    const remote = app.repo.remoteUrl;
    const parents = c.parents;
    pane.innerHTML = String(html`
      <div class="detail-top">
        <span class="sha-pill" title="${c.hash}">${isWt ? "working tree" : short(c.hash)}</span>
        ${isWt ? "" : html`<button class="icon-btn" data-act="copy" title="Copy full commit id" aria-label="Copy commit id">${raw(icons.copy)}</button>`}
        <span class="spacer"></span>
        ${!isWt && remote ? html`<a class="btn btn-sm btn-ghost" href="${remote}/${remote.includes("bitbucket.org") ? "commits" : "commit"}/${c.hash}" target="_blank" rel="noopener noreferrer">${raw(icons.external)} Open on ${hostName(remote)}</a>` : ""}
        <a class="icon-btn" href="#/" title="Close (Esc)" aria-label="Close">${raw(icons.close)}</a>
      </div>
      <div class="detail-head">
        ${stash ? html`<span class="refs"><span class="ref ref-stash" title="A stash: changes put aside with git stash">${raw(icons.stash)}${stash.ref}</span></span>` : ""}
        ${refBadges(c.refs, { max: 12 })}
        <h2 class="subject">${c.subject || "(no message)"}</h2>
        ${c.body ? html`<pre class="body">${c.body}</pre>` : ""}
        ${people()}
        <dl class="meta">
          ${parents.length ? html`<dt>${parents.length > 1 ? "Parents" : "Parent"}</dt><dd>${parents.map((p) => html`<a class="sha-link" href="#/commit/${p}">${short(p)}</a>`)}</dd>` : html`<dt>Parent</dt><dd class="muted">none (root commit)</dd>`}
          ${isWt ? "" : html`<dt>Contained in</dt><dd class="contains">${raw('<span class="muted small">…</span>')}</dd>`}
        </dl>
        <div class="detail-actions">
          ${isWt ? "" : html`<button class="btn btn-sm" data-act="travel" data-which="from" title="Start a time travel here, then pick where to go">${raw(icons.compare)} Travel from here</button>
            <button class="btn btn-sm" data-act="travel" data-which="to" title="Pick this as the destination of a time travel">Travel to here</button>`}
          ${!isWt && app.repo.head && c.hash !== app.repo.head ? html`<a class="btn btn-sm btn-ghost" href="#/compare/${c.hash}..HEAD" title="From this commit to where you are now">To HEAD</a>` : ""}
          ${!isWt && app.repo.changes ? html`<a class="btn btn-sm btn-ghost" href="#/compare/${c.hash}..${WORKTREE}" title="From this commit to your uncommitted working tree">To working tree</a>` : ""}
          ${isWt ? "" : html`<button class="btn btn-sm btn-ghost" data-act="commands" title="Git commands for this commit: switch to it, branch, tag, cherry-pick, revert">${raw(icons.copy)} Commands</button>`}
          ${!isWt && app.repo.edit ? html`<button class="btn btn-sm btn-edit" data-act="edit" title="Reword, change author or date, squash, drop or revert this commit, or check out, branch, tag or cherry-pick">Edit</button>` : ""}
        </div>
      </div>
      <div class="detail-tabs" role="tablist">
        <a role="tab" href="${link("changes")}" class="${opts.tab === "changes" ? "active" : ""}">Changes</a>
        ${isWt ? "" : html`<a role="tab" href="${link("files")}" class="${opts.tab === "files" ? "active" : ""}">Files</a>`}
        ${parents.length > 1 && opts.tab === "changes" && !stash ? html`<label class="parent-pick">against
            <select data-act="parent">${parents.map((p, i) => html`<option value="${i}" ${i === opts.parent ? "selected" : ""}>parent ${i + 1} · ${short(p)}</option>`)}</select></label>` : ""}
      </div>
      <div class="detail-body"></div>`);

    if (!isWt && !stash) loadContains();
    if (stash) {
      const dd = $(".contains", pane);
      if (dd) dd.innerHTML = String(html`<span class="muted small">Not on a branch: a stash, saved ${relTime(stash.date)}</span>`);
    }
    drawBody();
  }

  async function loadContains() {
    const dd = $(".contains", pane);
    try {
      const res = await api("contains", { rev: commit.hash });
      if (!alive || !dd) return;
      const items = [
        ...res.branches.map((n) => html`<span class="ref ref-branch">${n}</span>`),
        ...res.tags.slice(0, 8).map((n) => html`<span class="ref ref-tag">${raw(icons.tag)}${n}</span>`),
        ...res.remotes.slice(0, 6).map((n) => html`<span class="ref ref-remote">${n}</span>`),
      ];
      const more = res.tags.length - 8 + Math.max(0, res.remotes.length - 6);
      dd.innerHTML = items.length
        ? String(html`<span class="refs wrap">${items}${more > 0 ? html`<span class="muted small">+${more} more</span>` : ""}</span>`)
        : `<span class="muted small">Not on any branch or tag</span>`;
    } catch {
      if (dd) dd.innerHTML = `<span class="muted small">unknown</span>`;
    }
  }

  function drawBody() {
    const body = $(".detail-body", pane);
    if (opts.tab === "files" && !isWt) return browse(body);
    if (isWt) {
      // Like `git status`: what's staged for the next commit, and what isn't (including untracked files).
      body.innerHTML = String(html`<section class="wt-group"><h3 class="wt-title">Staged</h3><div class="wt-staged"></div></section>
        <section class="wt-group"><h3 class="wt-title">Not staged</h3><div class="wt-unstaged"></div></section>`);
      const shared = { onOpenFile: null, onFileHistory: (p) => app.showFileHistory(p) };
      mountChanges($(".wt-staged", body), { ...shared, from: commit.parents[0] || "", to: INDEX, emptyTitle: "Nothing staged", emptyDetail: "Changes you stage with git add show up here." });
      mountChanges($(".wt-unstaged", body), { ...shared, from: INDEX, to: WORKTREE, emptyTitle: "Nothing else changed", emptyDetail: "Everything that changed is staged." });
      return;
    }
    const parent = commit.parents[opts.parent] ?? "";
    mountChanges(body, {
      from: isWt ? commit.parents[0] || "" : parent,
      to: commit.hash,
      note: stash ? "vs the commit it was made on" : commit.parents.length > 1 ? `vs parent ${opts.parent + 1}` : !commit.parents.length ? "root commit" : "",
      onOpenFile: isWt ? null : (p) => app.navigate(link("files", p)),
      onFileHistory: (p) => app.showFileHistory(p),
    });
  }

  // ---------------------------------------------------------------- browsing

  function crumbs(path, isFile) {
    const parts = path ? path.split("/") : [];
    let acc = "";
    return html`<nav class="crumbs" aria-label="Path"><a href="${link("files")}">${raw(icons.folder)}root</a>${parts.map((p, i) => {
      acc += (acc ? "/" : "") + p;
      const last = i === parts.length - 1;
      return html`<span class="sep">/</span>${last && isFile ? html`<strong>${p}</strong>` : html`<a href="${link("files", acc)}">${p}</a>`}`;
    })}</nav>`;
  }

  async function browse(body) {
    const path = opts.path || "";
    body.innerHTML = String(loading());
    try {
      // A path may be a directory or a file: try the directory listing first.
      const parent = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
      let entry = null;
      if (path) {
        const listing = await api("tree", { rev: commit.hash, path: parent });
        entry = listing.entries.find((e) => e.path === path);
        if (!entry) throw new Error(`${path} does not exist in ${short(commit.hash)}`);
      }
      if (!alive) return;
      if (!entry || entry.type === "tree") return showDir(body, path);
      if (entry.type === "commit") {
        body.innerHTML = String(html`${crumbs(path, true)}${empty("Submodule", `Points at ${short(entry.oid)}`)}`);
        return;
      }
      return showFile(body, path, entry);
    } catch (err) {
      body.innerHTML = String(html`${crumbs(path, false)}${errorBox(err)}`);
    }
  }

  async function showDir(body, path) {
    const listing = await api("tree", { rev: commit.hash, path });
    if (!alive) return;
    body.innerHTML = String(html`${crumbs(path, false)}
      <div class="tree">${path ? html`<a class="tree-row" href="${link("files", path.split("/").slice(0, -1).join("/"))}"><span class="i"></span><span>..</span></a>` : ""}
      ${listing.entries.map(
        (e) => html`<a class="tree-row" href="${link("files", e.path)}">${raw(e.type === "tree" ? icons.folder : e.type === "commit" ? icons.module : icons.file)}<span class="${e.type === "tree" ? "dir" : ""}">${e.name}</span><span class="muted small">${e.type === "blob" ? bytes(e.size) : ""}</span></a>`,
      )}</div>`);
  }

  async function showFile(body, path, entry) {
    const blame = opts.blame;
    body.innerHTML = String(loading(blame ? "Running blame" : "Loading file"));
    const [blob, bl] = await Promise.all([
      api("blob", { rev: commit.hash, path }),
      blame ? api("blame", { rev: commit.hash, path }) : null,
    ]);
    if (!alive) return;
    const lines = blob.binary ? [] : blob.content.replace(/\n$/, "").split("\n");
    body.innerHTML = String(html`${crumbs(path, true)}
      <div class="file-bar">
        <span class="muted small">${blob.binary ? "binary" : plural(lines.length, "line")} · ${bytes(entry.size)}</span>
        <span class="spacer"></span>
        ${blob.binary ? "" : html`<button class="btn btn-sm ${blame ? "btn-primary" : ""}" data-act="blame" aria-pressed="${Boolean(blame)}">Blame</button>`}
        ${globalThis.gitTmBridge?.openFile ? html`<button class="btn btn-sm" data-act="open-editor" title="Open current file in VS Code">${raw(icons.external)} Open in Editor</button>` : ""}
        <button class="btn btn-sm" data-act="file-history">${raw(icons.history)} History</button>
        ${blob.binary ? "" : html`<button class="btn btn-sm" data-act="copy-file">${raw(icons.copy)} Copy</button>`}
        ${blob.binary ? "" : html`<span class="line-pick"></span>`}
      </div>
      ${blob.binary ? empty("Binary file", "Binary content is not displayed.") : raw(codeTable(lines, bl, path))}
      ${blob.truncated ? html`<div class="diff-note">File truncated (showing the first 2 MB)</div>` : ""}`);
    body._content = blob.content;
    body._lines = null; // split when needed, for the function around picked lines
    body._blame = bl;
    showLines({ scroll: true });
  }

  // ---------------------------------------------------------------- picking lines

  /** Mark the picked lines in the file and offer their history. */
  function showLines({ scroll = false } = {}) {
    const body = $(".detail-body", pane);
    const table = body && $(".code-view", body);
    if (!table) return;
    const rows = table.tBodies[0].rows;
    // Lines past the end (the file is shorter at this commit, or only partly shown) can't be picked.
    if (opts.lines && opts.lines.start > rows.length) opts.lines = null;
    const r = opts.lines ? { start: opts.lines.start, end: Math.min(opts.lines.end, rows.length) } : null;
    const anchor = r ? rows[r.start - 1] : $("tr.sel", table); // a line to keep in place, below
    for (const tr of $$("tr.sel", table)) tr.classList.remove("sel", "sel-first", "sel-last");
    if (r) {
      for (let n = r.start; n <= r.end; n++) rows[n - 1].classList.add("sel");
      rows[r.start - 1].classList.add("sel-first");
      rows[r.end - 1].classList.add("sel-last");
      if (scroll) rows[r.start - 1].scrollIntoView({ block: "center" });
    }
    const pick = $(".line-pick", body);
    if (!pick) return;
    const before = anchor?.getBoundingClientRect().top;
    pick.innerHTML = r
      ? String(html`<button class="btn btn-sm btn-primary" data-act="line-history" title="The commits that changed ${lineRangeLabel(r)}">${raw(icons.history)} History of ${lineRangeLabel(r)}</button>${
          fnButton(r)
        }<button class="icon-btn" data-act="clear-lines" title="Clear (Esc)" aria-label="Clear the picked lines">${raw(icons.close)}</button>`)
      : "";
    // In a narrow pane the button wraps the (sticky) bar onto another row, which pushes the code down
    // under the pointer, so a shift-click could land on the wrong line. Chrome and Firefox keep the
    // code in place themselves (scroll anchoring), at the next frame; Safari doesn't. So look after
    // that, and scroll by whatever the line still moved.
    if (anchor && !scroll) {
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          const moved = anchor.getBoundingClientRect().top - before;
          if (moved) pane.scrollTop += moved;
        }),
      );
    }
  }

  /**
   * "History of name()": line history over the whole function (or class) around the picked lines.
   */
  function fnButton(r) {
    const body = $(".detail-body", pane);
    body._lines ??= (body._content ?? "").replace(/\n$/, "").split("\n");
    pickedFn = enclosingFunction(body._lines, opts.path, r.start, r.end);
    if (!pickedFn) return "";
    const range = lineRangeLabel(pickedFn);
    return html`<button class="btn btn-sm" data-act="function-history" title="The commits that changed ${pickedFn.label}, ${range}">${raw(icons.history)} History of <code>${pickedFn.label}</code></button>`;
  }

  /** Click a line number to pick it (again to unpick it); shift-click another to pick the lines between. */
  function pickLine(n, extend) {
    const r = opts.lines;
    if (extend && anchor) opts.lines = { start: Math.min(anchor, n), end: Math.max(anchor, n) };
    else if (r && r.start === n && r.end === n) opts.lines = null;
    else {
      opts.lines = { start: n, end: n };
      anchor = n;
    }
    setLines(opts.lines);
  }

  function setLines(r) {
    opts.lines = r;
    if (!r) anchor = null;
    // Keep the pick in the address, so Back from line history comes back to it, without loading the
    // file again (a hash change would).
    globalThis.history.replaceState(null, "", fileHref());
    showLines();
  }

  /**
   * Blame's "before this change": the file in the parent of the commit that last changed a line, with
   * that line picked and blame on, to step back through the versions of some code. The line is the
   * picked one when it's in this blame group, else the group's first.
   */
  async function blameBefore(i, button) {
    const bl = $(".detail-body", pane)?._blame;
    const h = bl?.lines[i];
    const c = h && bl.commits[h];
    if (!c?.previous) return;
    let n = i;
    const picked = opts.lines ? opts.lines.start - 1 : -1;
    for (let k = i; k < bl.lines.length && bl.lines[k] === h; k++) if (k === picked) n = picked;
    button.disabled = true;
    try {
      // Where the line was in the parent: the commit's diff of the file says how far it moved.
      const { patch } = await api("patch", { from: c.previous.hash, to: h, path: c.path || opts.path, oldPath: c.previous.path, context: 0 });
      if (!alive) return;
      const { line } = lineBefore(patch, bl.orig[n]);
      app.navigate(fileLinesHash(c.previous.hash, c.previous.path, { start: line, end: line }, { blame: true }));
    } catch (err) {
      if (!alive) return;
      toast(err.message, "error");
      button.disabled = false;
    }
  }

  function codeTable(lines, bl, path) {
    const limit = 20000;
    const lang = detectLanguage(path);
    let hlState = null;
    let out = `<table class="code-view${bl ? " blame" : ""}"><tbody>`;
    let prev = null;
    let now = Date.now() / 1000;
    let oldest = now;
    if (bl) for (const c of Object.values(bl.commits)) oldest = Math.min(oldest, c.date || now);
    for (let i = 0; i < Math.min(lines.length, limit); i++) {
      let gutter = "";
      if (bl) {
        const h = bl.lines[i];
        const c = bl.commits[h] || {};
        const age = oldest < now ? (now - (c.date || now)) / (now - oldest) : 0;
        const first = h !== prev;
        prev = h;
        gutter = `<td class="blame-cell${first ? " first" : ""}" style="--age:${(1 - age).toFixed(2)}">${
          first
            ? `<a href="#/commit/${h}" title="${esc(c.subject || "")}"><span class="sha">${short(h)}</span><span class="who">${esc(c.author || "")}</span><span class="when">${c.date ? esc(relTime(c.date)) : ""}</span></a>${
                c.previous ? `<button class="blame-before" data-act="blame-before" data-i="${i}" title="Before this change: the file as it was before ${short(h)}" aria-label="Before this change">${icons.before}</button>` : ""
              }`
            : ""
        }</td>`;
      }
      const res = highlightLine(lines[i], lang, hlState);
      hlState = res.state;
      out += `<tr>${gutter}<td class="ln" data-n="${i + 1}"></td><td class="code">${res.html || " "}</td></tr>`;
    }
    out += "</tbody></table>";
    if (lines.length > limit) out += `<div class="diff-note">Showing the first ${limit.toLocaleString()} lines</div>`;
    return out;
  }

  // ---------------------------------------------------------------- events

  pane.onclick = (e) => {
    const ln = e.target.closest(".code-view td.ln");
    if (ln && Number(ln.dataset.n)) return pickLine(Number(ln.dataset.n), e.shiftKey);
    const t = e.target.closest("[data-act]");
    if (!t) return;
    switch (t.dataset.act) {
      case "travel":
        return app.views.history.travelPick(t.dataset.which, commit);
      case "edit":
        return openEdit(app, commit);
      case "commands":
        return openCommands(app, commit);
      case "copy":
        return copyText(commit.hash, "Commit id copied");
      case "blame":
        opts.blame = !opts.blame;
        globalThis.history.replaceState(null, "", fileHref());
        return drawBody();
      case "blame-before":
        return blameBefore(Number(t.dataset.i), t);
      // These two are the file viewer's buttons. The Changes tab has buttons with the same names that
      // its diff list handles itself; acting on those here too used to reset the filter it had just set.
      case "open-editor":
        if (t.closest(".file") || !opts.path) return;
        return globalThis.gitTmBridge?.openFile(opts.path);
      case "file-history":
        if (t.closest(".file") || !opts.path) return;
        return app.showFileHistory(opts.path);
      case "copy-file":
        return copyText($(".detail-body", pane)._content ?? "", "File copied");
      case "line-history":
        if (!opts.lines || !opts.path) return;
        return app.navigate(linesHash({ rev: commit.hash, path: opts.path, ...opts.lines }));
      case "clear-lines":
        return setLines(null);
      case "function-history":
        if (!pickedFn || !opts.path) return;
        return app.navigate(linesHash({ rev: commit.hash, path: opts.path, start: pickedFn.start, end: pickedFn.end, fn: pickedFn.label }));
    }
  };
  // Shift-click on line numbers picks a range; without this the browser also selects the text between.
  pane.onmousedown = (e) => {
    if (e.shiftKey && e.target.closest(".code-view td.ln")) e.preventDefault();
  };
  // Say what a line number click does when one is hovered. Set here rather than on every row, which
  // would add a title to each of up to 20,000 lines.
  pane.onmouseover = (e) => {
    const ln = e.target.closest(".code-view td.ln");
    if (ln && !ln.title) ln.title = "Click for this line's history, Shift + click for a range";
  };
  pane.onchange = (e) => {
    if (e.target.dataset.act === "parent") {
      opts.parent = Number(e.target.value);
      drawBody();
    }
  };

  return {
    update(next) {
      const tabChanged = next.tab !== opts.tab;
      const sameFile = !tabChanged && opts.tab === "files" && next.path === opts.path;
      const blameChanged = next.blame !== undefined && Boolean(next.blame) !== Boolean(opts.blame);
      opts = { ...opts, ...next };
      if (!sameFile) anchor = opts.lines?.start ?? null;
      if (!commit) return;
      // Only the picked lines changed (Back from line history): mark them in the file that's already shown.
      if (sameFile && !blameChanged && $(".code-view", pane)) {
        anchor = opts.lines?.start ?? anchor;
        return showLines({ scroll: true });
      }
      if (tabChanged) {
        draw();
        pane.scrollTop = 0;
      } else {
        drawBody();
        const tabs = $(".detail-tabs", pane);
        if (tabs && tabs.getBoundingClientRect().top < pane.getBoundingClientRect().top) tabs.scrollIntoView();
      }
    },
    /** Esc: unpick the lines picked in the open file. False when none are. */
    clearLines() {
      if (!opts.lines || opts.tab !== "files" || !$(".code-view", pane)) return false;
      setLines(null);
      return true;
    },
    destroy() {
      alive = false;
    },
  };
}

function hostName(url) {
  try {
    const h = new URL(url).hostname;
    if (h === "github.com") return "GitHub";
    if (h === "gitlab.com") return "GitLab";
    if (h === "bitbucket.org") return "Bitbucket";
    return h;
  } catch {
    return "remote";
  }
}

