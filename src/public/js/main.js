import { api, html, raw, $, $$, icons, toast, storage, copyText, openContextMenu, clearAvatars, historyWriteState, stashLabel, relTime, fullDate, WORKTREE } from "./ui.js";
import { createHistory } from "./history.js";
import { parseQuery, filterToQuery } from "./query.js";
import { createCompare } from "./compare.js";
import { createReflog } from "./reflog.js";
import { createInsights } from "./insights.js";
import { createLines, linesRoute, parseLineRange } from "./lines.js";
import { splitHash, decodePart } from "./route.js";

const app = {
  repo: null,
  ref: null, // history start point; null = all refs
  filter: null, // { message, author, path, code, follow }
  views: {},
  current: null,

  navigate(hash) {
    if (location.hash === hash) route();
    else location.hash = hash;
  },

  setRef(ref) {
    app.ref = ref || null;
    renderSidebar();
    app.views.history.reload();
    if (app.current !== "history" || location.hash.startsWith("#/commit/")) app.navigate("#/");
    closeSidebar();
  },

  /** Show one file's history (following renames). Closes the open commit, which can cover the list. */
  showFileHistory(path) {
    app.setFilter({ path, follow: true });
    if (location.hash.startsWith("#/commit/")) app.navigate("#/");
  },

  setFilter(filter) {
    app.filter = filter && Object.values(filter).some(Boolean) ? filter : null;
    $("#search").value = app.filter ? filterToQuery(app.filter) : "";
    app.views.history.reload();
    if (app.current !== "history") app.navigate("#/");
  },

  async reloadRepo() {
    app.repo = await api("repo");
    renderRepo();
    renderSidebar();
  },

  /** After git-tm itself changed history: refresh every view without the "changed on disk" banner. */
  async afterEdit() {
    await app.reloadRepo();
    try {
      fingerprint = (await api("state")).fingerprint;
    } catch {
      /* the next poll catches up */
    }
    $("#banner").hidden = true;
    app.views.history.reload();
    app.views.reflog.invalidate();
    app.views.insights.invalidate();
    if (app.current === "reflog") app.views.reflog.load();
    else if (app.current === "compare") route();
  },
};

// ------------------------------------------------------------------ search

async function onSearch(e) {
  e.preventDefault();
  const q = $("#search").value.trim();
  if (!q) return app.setFilter(null);
  if (/^[0-9a-f]{4,64}$/i.test(q)) {
    try {
      const { commit } = await api("commit", { rev: q });
      $("#search").blur();
      return app.navigate(`#/commit/${commit.hash}`);
    } catch {
      /* not a commit id: search messages instead */
    }
  }
  app.setFilter(parseQuery(q));
  $("#search").blur();
}

// ------------------------------------------------------------------ header + sidebar

// In the VS Code extension, edit mode is a setting rather than a command-line flag.
const inVsCode = Boolean(globalThis.gitTmBridge);

function renderRepo() {
  const r = app.repo;
  const where = r.branch ?? (r.head ? `detached at ${r.head.slice(0, 7)}` : "no commits yet");
  $("#repo").innerHTML = String(html`<span class="repo-name" title="${r.root}">${r.name}</span>
    <span class="repo-branch" title="Current branch">${raw(icons.branch)}${where}</span>
    ${r.edit ? html`<span class="edit-badge" title="${inVsCode ? "gitTm.enableEditMode is on" : "Started with --edit"}: history can be changed. Every edit is backed up and can be undone.">Edit mode</span>` : ""}`);
  document.title = `${r.name} · Git Time Machine`;
  const mb = $("#mode-banner");
  if (mb) {
    if (r.edit) {
      mb.className = "mode-banner edit";
      mb.dataset.mode = "edit";
      mb.hidden = false;
      mb.innerHTML = String(html`<span><strong>Edit mode active</strong> — read-only protection is off. History can be rewritten here; every edit is previewed and backed up for Undo.</span>`);
      mb.onclick = null;
    } else {
      const show = !storage.get("hide-edit-hint", false);
      mb.className = "mode-banner";
      mb.hidden = !show;
      // Redraw when switching from edit mode (the setting can change while the page is open).
      if (show && mb.dataset.mode !== "read-only") {
        mb.dataset.mode = "read-only";
        const how = inVsCode ? html`Turn on the <code>gitTm.enableEditMode</code> setting` : html`Restart with <code>git-tm --edit</code>`;
        mb.innerHTML = String(html`<span><strong>Read-only mode</strong> — want to reword, squash, drop, or revert commits? ${how}</span>
          <button class="icon-btn" data-act="dismiss-mode" title="Dismiss" aria-label="Dismiss">${raw(icons.close)}</button>`);
        mb.onclick = (e) => {
          if (e.target.closest("[data-act=dismiss-mode]")) {
            mb.hidden = true;
            storage.set("hide-edit-hint", true);
          }
        };
      }
    }
  }
}

const collapsed = new Set(storage.get("collapsed", ["tags"]));

function section(id, title, count, body) {
  const isCollapsed = collapsed.has(id);
  return html`<section class="side-section ${isCollapsed ? "collapsed" : ""}" data-section="${id}">
    <button class="side-title" data-toggle="${id}" aria-expanded="${!isCollapsed}">${raw(icons.chevron)}<span>${title}</span><span class="count">${count}</span></button>
    <div class="side-body">${body}</div>
  </section>`;
}

function refItem({ ref, label, icon, extra = "", title, current = false }) {
  const active = (app.ref ?? null) === ref;
  return html`<div class="side-item ${active ? "active" : ""} ${current ? "current" : ""}" data-ref="${ref ?? ""}" title="${title || label}" role="button" tabindex="0">
    ${raw(icon)}<span class="label">${label}</span>${extra}
    ${ref ? html`<button class="mini-btn" data-compare="${ref}" title="Compare with ${app.repo.branch || "HEAD"}" aria-label="Compare ${label}">${raw(icons.compare)}</button>` : ""}
  </div>`;
}

function renderSidebar() {
  const r = app.repo;
  const q = ($("#ref-filter")?.value || "").toLowerCase();
  const match = (name) => !q || name.toLowerCase().includes(q);

  const branches = r.branches.filter((b) => match(b.name));
  const remotes = r.remotes.filter((b) => match(b.name));
  const tags = r.tags.filter((t) => match(t.name));

  const byRemote = {};
  for (const rb of remotes) (byRemote[rb.remote] ??= []).push(rb);

  const branchItems = branches.map((b) =>
    refItem({
      ref: b.name,
      label: b.name,
      icon: b.name === r.branch ? icons.head : icons.branch,
      current: b.name === r.branch,
      title: b.upstream ? `${b.name} → ${b.upstream}${b.gone ? " (gone)" : ""}` : b.name,
      extra: html`<span class="track">${b.ahead ? html`<span title="${b.ahead} ahead of ${b.upstream}">↑${b.ahead}</span>` : ""}${
        b.behind ? html`<span title="${b.behind} behind ${b.upstream}">↓${b.behind}</span>` : ""
      }${b.gone ? html`<span title="Upstream branch was deleted">gone</span>` : ""}</span>`,
    }),
  );

  const remoteBody = Object.entries(byRemote).map(
    ([name, list]) => html`<div class="side-group">${list.map((rb) => refItem({ ref: rb.name, label: rb.name, icon: icons.remote }))}</div>`,
  );

  const stashes = (r.stashes || []).filter((s) => match(s.message) || match(s.ref));
  const stashItems = stashes.map((s) => {
    const l = stashLabel(s.message);
    return html`<a class="side-item stash" href="#/commit/${s.hash}" title="${s.ref}${l.branch ? ` on ${l.branch}` : ""} · ${fullDate(s.date)}">
      ${raw(icons.stash)}<span class="label">${l.wip ? html`<span class="muted">WIP</span> ` : ""}${l.text}</span><span class="count">${relTime(s.date)}</span></a>`;
  });

  const tagItems = tags.slice(0, 500).map((t) =>
    refItem({ ref: t.name, label: t.name, icon: icons.tag, title: t.message ? `${t.name}: ${t.message}` : t.name }),
  );

  const head = r.head
    ? html`<div class="side-list">
        ${refItem({ ref: null, label: "All branches", icon: icons.history })}
        ${r.changes ? html`<a class="side-item worktree" href="#/compare/HEAD..${WORKTREE}">${raw(icons.dot)}<span class="label">Uncommitted changes</span><span class="count">${r.changes}</span></a>` : ""}
      </div>`
    : html`<div class="empty small"><span>This repository has no commits yet.</span></div>`;

  $("#sidebar").innerHTML = String(html`
    <div class="side-filter"><input id="ref-filter" type="search" placeholder="Filter branches, tags, stashes" value="${q}" autocomplete="off" spellcheck="false" aria-label="Filter branches, tags and stashes"></div>
    <div class="side-scroll">
      ${head}
      ${r.branches.length ? section("branches", "Branches", r.branches.length, branchItems.length ? branchItems : html`<div class="side-none">No match</div>`) : ""}
      ${r.remotes.length ? section("remotes", "Remotes", r.remotes.length, remoteBody.length ? remoteBody : html`<div class="side-none">No match</div>`) : ""}
      ${r.tags.length ? section("tags", "Tags", r.tags.length, tagItems.length ? tagItems : html`<div class="side-none">No match</div>`) : ""}
      ${(r.stashes || []).length ? section("stashes", "Stashes", r.stashes.length, stashItems.length ? stashItems : html`<div class="side-none">No match</div>`) : ""}
    </div>
    <div class="side-foot">${r.gitVersion ? `git ${r.gitVersion}` : ""}</div>`);

  if (q) {
    const input = $("#ref-filter");
    input.focus();
    input.setSelectionRange(q.length, q.length);
  }
}

function onSidebarClick(e) {
  const cmp = e.target.closest("[data-compare]");
  if (cmp) {
    e.stopPropagation();
    const base = app.repo.branch || "HEAD";
    closeSidebar();
    return app.navigate(`#/compare/${encodeURIComponent(base)}...${encodeURIComponent(cmp.dataset.compare)}`);
  }
  const tog = e.target.closest("[data-toggle]");
  if (tog) {
    const id = tog.dataset.toggle;
    if (collapsed.has(id)) collapsed.delete(id);
    else collapsed.add(id);
    storage.set("collapsed", [...collapsed]);
    const sec = tog.closest(".side-section");
    sec.classList.toggle("collapsed");
    tog.setAttribute("aria-expanded", String(!collapsed.has(id)));
    return;
  }
  const item = e.target.closest("[data-ref]");
  if (item) app.setRef(item.dataset.ref || null);
  if (e.target.closest(".worktree, .stash")) closeSidebar();
}

function closeSidebar() {
  document.body.classList.remove("sidebar-open");
}

// ------------------------------------------------------------------ routing

function route() {
  const { view, rest, params } = splitHash(location.hash);
  let name = "history";
  if (view === "compare") name = "compare";
  else if (view === "reflog") name = "reflog";
  else if (view === "insights") name = "insights";
  else if (view === "lines") name = "lines";

  // Line history is part of History, so that tab stays lit.
  for (const a of $$("#tabs a")) a.classList.toggle("active", a.dataset.view === (name === "lines" ? "history" : name));

  if (app.current !== name) {
    app.views[app.current]?.hide?.();
    const v = app.views[name];
    const main = $("#main");
    main.replaceChildren(v.el);
    app.current = name;
    v.show?.();
  }

  if (name === "history") {
    if (view === "commit" && rest[0]) {
      const [hashId, tab, ...pathParts] = rest;
      app.views.history.open(decodePart(hashId), {
        tab: tab || "changes",
        path: pathParts.map(decodePart).join("/"),
        lines: parseLineRange(params.get("lines")),
        // Only when asked for: opening another file in the tree keeps blame as it was.
        ...(params.get("blame") === "1" ? { blame: true } : {}),
      });
    } else {
      app.views.history.open(null);
    }
  } else if (name === "compare") {
    app.views.compare.load(rest.join("/"));
  } else if (name === "reflog") {
    app.views.reflog.load();
  } else if (name === "insights") {
    app.views.insights.load();
  } else if (name === "lines") {
    app.views.lines.load(linesRoute(rest, params));
  }
}

// ------------------------------------------------------------------ live updates

let fingerprint = null;
let offline = false;

async function poll() {
  if (document.hidden && !offline) return;
  // While git-tm itself moves a branch, or if it did during this request, the change isn't news:
  // afterEdit() picks up the new state.
  const before = historyWriteState();
  if (before.busy) return;
  try {
    const { fingerprint: fp } = await api("state");
    const after = historyWriteState();
    if (after.seq !== before.seq) return;
    if (fp === after.fingerprint && fp !== fingerprint) {
      fingerprint = fp; // the state right after git-tm's own edit
      return;
    }
    if (fingerprint && fp !== fingerprint) {
      await app.reloadRepo();
      showBanner("changed");
    }
    fingerprint = fp;
  } catch {
    /* the offline banner is shown by the gtm-offline event */
  }
}

function showBanner(kind) {
  const b = $("#banner");
  b.dataset.kind = kind;
  b.innerHTML =
    kind === "offline"
      ? `<span class="spinner"></span><span>Lost connection to git-tm. Start it again in your terminal; this page reconnects by itself.</span>`
      : `<span>The repository changed on disk.</span><button class="btn btn-sm btn-primary" data-act="reload">Refresh history</button><button class="icon-btn" data-act="dismiss" aria-label="Dismiss">${icons.close}</button>`;
  b.hidden = false;
}

window.addEventListener("gtm-offline", () => {
  if (offline) return;
  offline = true;
  showBanner("offline");
});

window.addEventListener("gtm-online", async () => {
  if (!offline) return;
  offline = false;
  $("#banner").hidden = true;
  try {
    await app.reloadRepo();
  } catch {
    return;
  }
  app.views.history.reload();
  app.views.reflog.invalidate();
  app.views.insights.invalidate();
  route();
  toast("Reconnected to git-tm", "success");
});

$("#banner").addEventListener("click", (e) => {
  const act = e.target.closest("[data-act]")?.dataset.act;
  if (!act) return;
  $("#banner").hidden = true;
  if (act === "reload") {
    app.views.history.reload();
    app.views.reflog.invalidate();
    app.views.insights.invalidate();
    if (app.current === "reflog") app.views.reflog.load();
  }
});

async function onFetch() {
  const btn = $("#fetch-btn");
  if (btn.classList.contains("busy")) return;
  btn.classList.add("busy");
  try {
    await api("fetch", {}, { method: "POST" });
    await app.reloadRepo();
    app.views.history.reload();
    toast("Fetched all remotes", "success");
  } catch (err) {
    toast(`Fetch failed: ${err.message}`, "error", 6000);
  } finally {
    btn.classList.remove("busy");
  }
}

// ------------------------------------------------------------------ theme

function cycleTheme() {
  const root = document.documentElement;
  const dark = root.dataset.theme ? root.dataset.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
  const next = dark ? "light" : "dark";
  root.dataset.theme = next;
  try {
    localStorage.setItem("gtm-theme", next);
  } catch {}
}

// ------------------------------------------------------------------ keyboard

let pendingG = false;
function onKey(e) {
  const typing = e.target.closest("input, textarea, select, [contenteditable]");
  if (e.key === "Escape") {
    if (typing) {
      e.target.blur();
      if (e.target.id === "search" && app.filter) app.setFilter(null);
      return;
    }
    if (document.body.classList.contains("sidebar-open")) return closeSidebar();
    if (app.current === "history") {
      if (app.views.history.cancelPicking()) return;
      if (app.views.history.clearLines()) return;
      if (location.hash.startsWith("#/commit/")) return app.navigate("#/");
      if (app.filter) return app.setFilter(null);
    }
    if (app.current === "lines") return app.views.lines.back();
    return;
  }
  if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
  // A modal dialog (Edit) is open: its own buttons handle the keyboard, not the views behind it.
  if (document.querySelector("dialog[open]")) return;
  if (pendingG) {
    pendingG = false;
    const to = { h: "#/", c: "#/compare", r: "#/reflog", i: "#/insights" }[e.key];
    if (to) {
      e.preventDefault();
      return app.navigate(to);
    }
  }
  switch (e.key) {
    case "/":
      e.preventDefault();
      $("#search").focus();
      $("#search").select();
      return;
    case "?":
      return $("#help").showModal();
    case "g":
      pendingG = true;
      setTimeout(() => (pendingG = false), 800);
      return;
  }
  if (app.current === "history") app.views.history.onKey(e);
  else if (app.current === "compare") app.views.compare.onKey(e);
  else if (app.current === "lines") app.views.lines.onKey(e);
}

// ------------------------------------------------------------------ boot

async function boot() {
  $("#search-form").addEventListener("submit", onSearch);
  $("#search").addEventListener("search", () => {
    if (!$("#search").value && app.filter) app.setFilter(null);
  });
  $("#sidebar").addEventListener("click", onSidebarClick);
  $("#sidebar").addEventListener("contextmenu", (e) => {
    const item = e.target.closest("[data-ref]");
    if (!item || !item.dataset.ref) return;
    const ref = item.dataset.ref;
    const base = app.repo.branch || "HEAD";
    openContextMenu(e, [
      { label: "View history", icon: icons.history, onClick: () => app.setRef(ref) },
      ref !== base
        ? {
            label: `Compare with ${base}`,
            icon: icons.compare,
            onClick: () => {
              closeSidebar();
              app.navigate(`#/compare/${encodeURIComponent(base)}...${encodeURIComponent(ref)}`);
            },
          }
        : null,
      "sep",
      { label: "Copy ref name", icon: icons.copy, onClick: () => copyText(ref, "Ref name copied") },
    ]);
  });
  $("#sidebar").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && e.target.matches("[data-ref]")) app.setRef(e.target.dataset.ref || null);
  });
  $("#sidebar").addEventListener("input", (e) => {
    if (e.target.id === "ref-filter") renderSidebar();
  });
  $("#sidebar-toggle").addEventListener("click", () => document.body.classList.toggle("sidebar-open"));
  // The slide-out branch panel (narrow windows, VS Code) closes when you click anywhere else.
  document.addEventListener("pointerdown", (e) => {
    if (document.body.classList.contains("sidebar-open") && !e.target.closest("#sidebar, #sidebar-toggle")) closeSidebar();
  });
  $("#fetch-btn").addEventListener("click", onFetch);
  $("#theme-btn").addEventListener("click", cycleTheme);
  $("#help-btn").addEventListener("click", () => $("#help").showModal());
  $("#help-close").addEventListener("click", () => $("#help").close());
  document.addEventListener("keydown", onKey);
  window.addEventListener("hashchange", route);

  try {
    await app.reloadRepo();
  } catch (err) {
    $("#main").innerHTML = String(html`<div class="empty error"><strong>Could not load the repository</strong><span>${err.message}</span></div>`);
    return;
  }
  if (!app.repo.remotes.length) $("#fetch-btn").hidden = true;

  app.views.history = createHistory(app);
  app.views.compare = createCompare(app);
  app.views.reflog = createReflog(app);
  app.views.insights = createInsights(app);
  app.views.lines = createLines(app);
  route();

  let pollTimer = setInterval(poll, 3000);
  poll();
  document.addEventListener("visibilitychange", poll);
  // VS Code extension: its Git integration reports changes as they happen, so check right away and
  // keep the timer only as a slow fallback.
  window.addEventListener("gtm-changed", () => poll());
  window.addEventListener("gtm-live", () => {
    clearInterval(pollTimer);
    pollTimer = setInterval(poll, 15000);
  });

  // VS Code extension: open filtered (File History), jump to a view/commit, retarget an open panel, or pick up changed settings.
  const applyQuery = (q) => {
    if (typeof q !== "string") return;
    $("#search").value = q;
    app.setFilter(q.trim() ? parseQuery(q) : null);
  };
  const applyHash = (h) => {
    if (typeof h === "string" && h.startsWith("#/")) app.navigate(h);
  };
  if (globalThis.gitTmBridge?.initialQuery) applyQuery(globalThis.gitTmBridge.initialQuery);
  if (globalThis.gitTmBridge?.initialHash) applyHash(globalThis.gitTmBridge.initialHash);
  window.addEventListener("gtm-query", (e) => applyQuery(e.detail));
  window.addEventListener("gtm-navigate", (e) => applyHash(e.detail));
  window.addEventListener("gtm-refresh", async () => {
    try {
      clearAvatars(); // refilled by the next responses if avatars are still on
      await app.reloadRepo();
      app.views.history.reload();
      app.views.history.redrawDetail(); // its Edit button follows the setting
      app.views.reflog.invalidate();
      app.views.insights.invalidate();
      if (app.current !== "history") route();
    } catch (err) {
      toast(err.message, "error");
    }
  });
  globalThis.gitTmBridge?.ready?.();
}

boot();

