// Reflog view: recent HEAD movements and read-only recovery of lost commits.

import { api, html, raw, $, avatar, refBadges, relTime, fullDate, short, plural, icons, copyText, openContextMenu, loading, errorBox, empty } from "./ui.js";
import { mountBackups } from "./edit.js";

const PAGE = 200;

const ACTION_KIND = {
  commit: "commit",
  amend: "warn",
  reset: "danger",
  rebase: "warn",
  checkout: "move",
  switch: "move",
  merge: "merge",
  pull: "merge",
  "cherry-pick": "merge",
  branch: "move",
};

// Commands use the full hash: a 7-character one can match several objects in big repositories.
export function rescueCommands(hash) {
  return [
    { cmd: `git branch rescue-${short(hash)} ${hash}`, note: "Create a new branch pointing at this commit (safest)" },
    { cmd: `git cherry-pick ${hash}`, note: "Apply this commit onto your current branch" },
    { cmd: `git checkout ${hash}`, note: "Inspect this commit in detached HEAD" },
  ];
}

function showSubject(entry) {
  if (!entry.subject) return false;
  return !entry.message.includes(entry.subject);
}

export function createReflog(app) {
  const el = document.createElement("div");
  el.className = "reflog page";

  let entries = [];
  let done = true;
  let loaded = false;
  let gen = 0;
  let onlyLost = false;
  let query = "";
  const expanded = new Set();

  async function load({ more = false } = {}) {
    if (!more && loaded && el.childElementCount) return;
    const my = ++gen;
    if (!more) {
      entries = [];
      done = true;
      expanded.clear();
      backupsEl = null;
      el.innerHTML = String(html`
        <div class="page-head">
          <h1>Reflog</h1>
          <p class="muted">Recent <code>HEAD</code> movements — inspect or recover commits lost to <code>reset</code>, <code>rebase</code>, <code>amend</code>, or deleted branches.</p>
        </div>
        ${loading("Reading reflog")}`);
    }
    try {
      const res = await api("reflog", { skip: more ? entries.length : 0, limit: PAGE });
      if (my !== gen) return;
      entries = more ? entries.concat(res.entries) : res.entries;
      done = res.done;
      loaded = true;
      draw();
    } catch (err) {
      if (my !== gen) return;
      if (!more) el.lastElementChild.outerHTML = String(errorBox(err));
    }
  }

  function filtered() {
    const q = query.trim().toLowerCase();
    return entries.filter((e) => {
      if (onlyLost && !e.orphaned) return false;
      if (!q) return true;
      return (
        e.message.toLowerCase().includes(q) ||
        e.subject.toLowerCase().includes(q) ||
        e.action.toLowerCase().includes(q) ||
        e.hash.toLowerCase().startsWith(q) ||
        e.selector.toLowerCase().includes(q)
      );
    });
  }

  function renderItem(e) {
    const kind = ACTION_KIND[e.action] || "other";
    const isHead = app.repo?.head && e.hash === app.repo.head;
    const isOpen = expanded.has(e.index);
    const cmds = e.orphaned ? rescueCommands(e.hash) : null;
    return html`<article class="reflog-item${e.orphaned ? " orphaned" : ""}" data-index="${e.index}">
      <div class="reflog-row">
        <div class="reflog-left">
          <span class="reflog-sel">${e.selector}</span>
          <span class="reflog-act act-${kind}">${e.action}</span>
          ${e.orphaned ? html`<span class="reflog-lost" title="Not reachable from any branch, remote branch, or tag">lost</span>` : ""}
        </div>
        <div class="reflog-main">
          <div class="reflog-msg">
            <a class="reflog-link" href="#/commit/${e.hash}">${e.message || "(no message)"}</a>
            ${refBadges(e.refs, { max: 4 })}
          </div>
          ${showSubject(e) ? html`<div class="reflog-sub muted small">${e.subject}</div>` : ""}
        </div>
        <div class="reflog-meta">
          <a class="sha-link" href="#/commit/${e.hash}" title="Open commit ${e.hash}">${short(e.hash)}</a>
          ${e.author ? html`<span class="reflog-who" title="${e.author}">${avatar(e.author, e.email, 18)}</span>` : ""}
          <span class="reflog-when muted small" title="${fullDate(e.date)}">${relTime(e.date)}</span>
        </div>
        <div class="reflog-actions">
          ${!isHead && app.repo?.head ? html`<a class="btn btn-sm btn-ghost" href="#/compare/${e.hash}..HEAD" title="Time travel from this commit to HEAD">${raw(icons.compare)} To HEAD</a>` : ""}
          ${e.orphaned ? html`<button class="btn btn-sm ${isOpen ? "btn-primary" : ""}" data-act="rescue" data-index="${e.index}" aria-expanded="${isOpen}">Recover</button>` : ""}
        </div>
      </div>
      ${isOpen && cmds ? html`<div class="rescue-box">
        <div class="rescue-head">
          <strong>Recover commit <code>${short(e.hash)}</code></strong>
          <span class="muted small">git-tm stays read-only — copy a command to run in your terminal.</span>
        </div>
        <div class="rescue-cmds">${cmds.map(
          (c) => html`<div class="rescue-cmd">
            <div class="rescue-line"><code>${c.cmd}</code><button class="btn btn-sm" data-copy-cmd="${c.cmd}">${raw(icons.copy)} Copy</button></div>
            <span class="muted small">${c.note}</span>
          </div>`,
        )}</div>
      </div>` : ""}
    </article>`;
  }

  function draw() {
    if (!entries.length) {
      el.innerHTML = String(html`
        <div class="page-head">
          <h1>Reflog</h1>
          <p class="muted">Recent <code>HEAD</code> movements — read-only.</p>
        </div>
        ${backupsSlot()}
        ${empty("No reflog entries", "Git records HEAD movements here as you commit, checkout, reset, or rebase.")}`);
      mountSlot();
      return;
    }

    drawFull();
  }

  // Edits made in edit mode, with Undo, shown above the reflog when git-tm runs with --edit.
  // One element per load, moved into place on each redraw, so typing in the filter doesn't refetch it.
  let backupsEl = null;
  function backupsSlot() {
    return app.repo?.edit ? html`<div id="edit-backups"></div>` : "";
  }

  function mountSlot() {
    const slot = $("#edit-backups", el);
    if (!slot) return;
    if (!backupsEl) {
      backupsEl = document.createElement("section");
      backupsEl.className = "edit-backups";
      mountBackups(backupsEl, app);
    }
    slot.replaceWith(backupsEl);
  }

  function drawFull() {
    const lostCount = entries.filter((e) => e.orphaned).length;
    const list = filtered();
    const hadFocus = document.activeElement?.id === "reflog-filter";
    const selStart = hadFocus ? document.activeElement.selectionStart : null;

    el.innerHTML = String(html`
      <div class="page-head">
        <h1>Reflog</h1>
        <p class="muted">Recent <code>HEAD</code> movements — inspect or recover commits lost to <code>reset</code>, <code>rebase</code>, <code>amend</code>, or deleted branches.</p>
      </div>
      ${backupsSlot()}
      <div class="reflog-bar">
        <div class="seg" role="group" aria-label="Filter reflog">
          <button data-filter="all" aria-pressed="${!onlyLost}">All <span class="seg-count">${entries.length}</span></button>
          <button data-filter="lost" aria-pressed="${onlyLost}">Lost commits <span class="seg-count${lostCount ? " warn" : ""}">${lostCount}</span></button>
        </div>
        <input id="reflog-filter" class="reflog-search" type="search" value="${query}" placeholder="Filter by action, message, or SHA" autocomplete="off" spellcheck="false" aria-label="Filter reflog entries" />
        <span class="spacer"></span>
        <span class="muted small">${plural(list.length, "entry", "entries")}</span>
      </div>
      ${list.length
        ? html`<div class="reflog-list">${list.map(renderItem)}</div>`
        : empty(onlyLost ? "No lost commits in reflog" : "No matching reflog entries", onlyLost ? "Every recent HEAD commit is reachable from a branch or tag." : "Try clearing the filter.")}
      ${!done ? html`<div class="reflog-more"><button class="btn" data-act="more">Load older entries</button></div>` : ""}`);

    mountSlot();

    if (hadFocus) {
      const inp = $("#reflog-filter", el);
      if (inp) {
        inp.focus();
        if (selStart !== null) inp.setSelectionRange(selStart, selStart);
      }
    }
  }

  el.addEventListener("click", (e) => {
    const copy = e.target.closest("[data-copy-cmd]");
    if (copy) return copyText(copy.dataset.copyCmd, "Command copied");

    const filterBtn = e.target.closest("[data-filter]");
    if (filterBtn) {
      onlyLost = filterBtn.dataset.filter === "lost";
      draw();
      return;
    }

    const act = e.target.closest("[data-act]");
    if (!act) return;
    if (act.dataset.act === "rescue") {
      const idx = Number(act.dataset.index);
      if (expanded.has(idx)) expanded.delete(idx);
      else expanded.add(idx);
      draw();
    } else if (act.dataset.act === "more") {
      act.disabled = true;
      act.textContent = "Loading…";
      load({ more: true });
    }
  });

  el.addEventListener("contextmenu", (e) => {
    const item = e.target.closest(".reflog-item");
    if (!item) return;
    const entry = entries.find((x) => x.index === Number(item.dataset.index));
    if (!entry) return;
    const isHead = app.repo?.head && entry.hash === app.repo.head;
    const rescueCmd = rescueCommands(entry.hash)[0].cmd;
    openContextMenu(e, [
      { label: "Open commit", icon: icons.file, onClick: () => app.navigate(`#/commit/${entry.hash}`) },
      !isHead && app.repo?.head ? { label: "Compare to HEAD", icon: icons.compare, onClick: () => app.navigate(`#/compare/${entry.hash}..HEAD`) } : null,
      "sep",
      { label: `Copy SHA (${short(entry.hash)})`, icon: icons.copy, onClick: () => copyText(entry.hash, "Commit SHA copied") },
      entry.orphaned ? "sep" : null,
      entry.orphaned ? { label: "Copy rescue command", icon: icons.copy, cls: "warn", onClick: () => copyText(rescueCmd, "Rescue command copied") } : null,
    ]);
  });

  el.addEventListener("input", (e) => {
    if (e.target.id === "reflog-filter") {
      query = e.target.value;
      draw();
    }
  });

  return {
    el,
    load: () => load({ more: false }),
    invalidate() {
      loaded = false;
    },
  };
}
