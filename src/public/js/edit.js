// Edit mode UI (`git tm --edit`): change a commit, preview the alternate timeline, apply, undo.
// The server does all the work and the safety checks; this module only collects input and
// shows what will happen before anything changes.

import { api, html, $, short, toast, relTime, fullDate, errorBox, loading, shownEmail } from "./ui.js";

const OPS = {
  reword: { label: "Reword", desc: "Change the commit message." },
  author: { label: "Change author", desc: "Change who wrote it, or when." },
  date: { label: "Change date", desc: "Change when this commit was authored." },
  squash: { label: "Squash into parent", desc: "Fold this commit into the one before it." },
  drop: { label: "Drop", desc: "Remove this commit and its changes." },
  revert: { label: "Revert", desc: "Add a new commit that undoes this one. Nothing is rewritten." },
};

const TREE_CHANGING = new Set(["drop", "revert"]);
const STATUS = { A: "added", D: "deleted", M: "modified", R: "renamed", C: "copied", T: "modified" };

function gitAtLeast(version, major, minor) {
  const m = String(version || "").match(/(\d+)\.(\d+)/);
  return Boolean(m) && (Number(m[1]) > major || (Number(m[1]) === major && Number(m[2]) >= minor));
}

/** Why an edit can't be used on this commit, or "" if it can. */
export function disabledReason(op, commit, { gitVersion, branches }) {
  if (!branches.length) return "Not on a local branch";
  const parents = commit.parents.length;
  if ((op === "squash" || op === "drop" || op === "revert") && parents === 0) return "The first commit";
  if ((op === "squash" || op === "drop" || op === "revert") && parents > 1) return "Merge commit";
  if (TREE_CHANGING.has(op) && !gitAtLeast(gitVersion, 2, 40)) return "Needs Git 2.40+";
  return "";
}

function dialogEl() {
  let dlg = document.getElementById("edit-dialog");
  if (!dlg) {
    dlg = document.createElement("dialog");
    dlg.id = "edit-dialog";
    dlg.className = "edit-dialog";
    dlg.setAttribute("aria-labelledby", "edit-title");
    document.body.append(dlg);
  }
  return dlg;
}

/** Open the edit dialog for a commit (from the commit detail pane). */
export async function openEdit(app, commit) {
  const dlg = dialogEl();
  const s = { step: "choose", op: null, branch: null, branches: [], fields: {}, preview: null, error: null, busy: false, confirmed: false };

  // Attach handlers first, so even the error view below (with its Close button) works.
  // They only call function declarations further down, which are hoisted.
  dlg.onclick = (e) => {
    if (e.target === dlg) return dlg.close(); // backdrop
    const opBtn = e.target.closest("[data-op]");
    if (opBtn && !opBtn.disabled) return startForm(opBtn.dataset.op);
    const act = e.target.closest("[data-act]")?.dataset.act;
    if (act === "close") dlg.close();
    else if (act === "back") {
      s.step = "choose";
      drawChoose();
    } else if (act === "back-form") {
      s.step = "form";
      drawForm();
    } else if (act === "preview") preview();
    else if (act === "apply") apply();
  };
  dlg.onchange = (e) => {
    const k = e.target.dataset?.field;
    if (k === "confirm") {
      s.confirmed = e.target.checked;
      const btn = $('[data-act="apply"]', dlg);
      if (btn) btn.disabled = !s.confirmed;
    } else if (k === "changeDate") {
      readFields();
      drawForm();
    }
  };

  dlg.innerHTML = String(loading("Checking branches"));
  if (!dlg.open) dlg.showModal();
  try {
    const res = await api("contains", { rev: commit.hash });
    s.branches = res.branches;
  } catch (err) {
    dlg.innerHTML = String(html`${errorBox(err)}<div class="edit-actions"><button class="btn" data-act="close">Close</button></div>`);
    return;
  }
  s.branch = s.branches.includes(app.repo.branch) ? app.repo.branch : s.branches[0] || null;

  function header(title) {
    return html`<div class="edit-head">
      <h2 id="edit-title">${title}</h2>
      <span class="sha-pill" title="${commit.hash}">${short(commit.hash)}</span>
      <span class="edit-subject">${commit.subject}</span>
    </div>`;
  }

  function branchPicker() {
    if (s.branches.length <= 1) return s.branch ? html`<p class="muted small">On branch <strong>${s.branch}</strong></p>` : "";
    return html`<label class="edit-field"><span>Branch to change</span>
      <select data-field="branch">${s.branches.map((b) => html`<option value="${b}" ${b === s.branch ? "selected" : ""}>${b}</option>`)}</select></label>`;
  }

  function drawChoose() {
    const ctx = { gitVersion: app.repo.gitVersion, branches: s.branches };
    dlg.innerHTML = String(html`
      ${header("Edit commit")}
      <div class="edit-ops">${Object.entries(OPS).map(([op, o]) => {
        const why = disabledReason(op, commit, ctx);
        return html`<button class="edit-op" data-op="${op}" ${why ? "disabled" : ""}>
          <strong>${o.label}</strong><span>${why || o.desc}</span></button>`;
      })}</div>
      <p class="muted small">You'll see a preview of the new timeline before anything changes, and every edit can be undone.</p>
      <div class="edit-actions"><button class="btn" data-act="close">Cancel</button></div>`);
  }

  function drawForm() {
    const f = s.fields;
    let body = "";
    if (s.op === "reword" || s.op === "squash") {
      body = html`<label class="edit-field"><span>${s.op === "squash" ? "Message for the combined commit" : "Commit message"}</span>
        <textarea data-field="message" rows="8" spellcheck="true">${f.message ?? ""}</textarea></label>`;
    } else if (s.op === "author") {
      body = html`<label class="edit-field"><span>Name</span><input data-field="name" value="${f.name ?? ""}" autocomplete="off" /></label>
        <label class="edit-field"><span>Email</span><input data-field="email" value="${f.email ?? ""}" autocomplete="off" ${shownEmail(commit.email) ? "" : html`placeholder="Unchanged (emails are hidden)"`} /></label>
        <label class="edit-check"><input type="checkbox" data-field="changeDate" ${f.changeDate ? "checked" : ""} /> Change the date too</label>
        ${f.changeDate ? html`<label class="edit-field"><span>Date</span><input type="datetime-local" data-field="date" value="${f.date ?? ""}" step="1" /></label>` : ""}`;
    } else if (s.op === "date") {
      body = html`<label class="edit-field"><span>Author date</span><input type="datetime-local" data-field="date" value="${f.date ?? ""}" step="1" /></label>`;
    } else if (s.op === "drop") {
      body = html`<p>This removes <strong>${commit.subject}</strong> and its changes from the branch. Later commits are kept and re-applied without it.</p>`;
    } else if (s.op === "revert") {
      body = html`<p>This adds a new commit on top of the branch that undoes <strong>${commit.subject}</strong>. Existing commits stay exactly as they are, so it's safe even if they're already pushed.</p>`;
    }
    dlg.innerHTML = String(html`
      ${header(OPS[s.op].label)}
      ${branchPicker()}
      <div class="edit-form">${body}</div>
      ${s.error ? errorBox(s.error) : ""}
      <div class="edit-actions">
        <button class="btn" data-act="back">Back</button>
        <span class="spacer"></span>
        <button class="btn btn-primary" data-act="preview" ${s.busy ? "disabled" : ""}>${s.busy ? "Working…" : "Preview"}</button>
      </div>`);
    $("textarea, input:not([type=checkbox])", dlg)?.focus();
  }

  function timelineRows(plan) {
    const rows = [];
    for (const r of plan.rewritten) {
      rows.push(html`<li class="${r.new ? "" : "dropped"}">
        <code class="old">${short(r.old)}</code><span class="arrow">${r.new ? "→" : "×"}</span>
        <code class="new">${r.new ? short(r.new) : "removed"}</code><span class="subj">${r.subject}</span></li>`);
    }
    for (const a of plan.added) {
      rows.push(html`<li class="added"><code class="old">new</code><span class="arrow">+</span><code class="new">${short(a.new)}</code><span class="subj">${a.subject}</span></li>`);
    }
    return rows;
  }

  function drawPreview(files) {
    const p = s.preview.plan;
    const pushed = p.pushed.length > 0 && p.type !== "revert";
    const fileNote = files === null
      ? html`<span class="muted small">Loading file changes…</span>`
      : files.files.length
        ? html`<div class="edit-files">${files.files.slice(0, 12).map((f) => html`<div><span class="status status-${STATUS[f.status] || "modified"}">${f.status}</span><code>${f.path}</code><span class="add">+${f.additions}</span><span class="del">−${f.deletions}</span></div>`)}${files.files.length > 12 ? html`<div class="muted small">and ${files.files.length - 12} more</div>` : ""}</div>`
        : html`<p class="muted small">No file changes: only commit details change, so your working tree isn't touched.</p>`;
    dlg.innerHTML = String(html`
      ${header("Preview the new timeline")}
      <p class="edit-summary">${p.summary}</p>
      <ul class="edit-timeline">${timelineRows(p)}</ul>
      <h3 class="edit-sub">Files at the tip of ${p.branch}</h3>
      ${fileNote}
      ${p.warnings.filter((w) => !w.startsWith("Paradox")).map((w) => html`<p class="edit-warn">${w}</p>`)}
      ${pushed ? html`<div class="edit-danger">
          <strong>These commits are already on ${p.pushed.join(", ")}.</strong>
          <p>Rewriting pushed history means a force-push, and anyone who already pulled these commits will have a different history from you. It can get messy. Revert is the safe alternative.</p>
          <label class="edit-check"><input type="checkbox" data-field="confirm" ${s.confirmed ? "checked" : ""} /> I understand this rewrites shared history</label>
        </div>` : ""}
      ${s.error ? errorBox(s.error) : ""}
      <div class="edit-actions">
        <button class="btn" data-act="back-form">Back</button>
        <span class="spacer"></span>
        <button class="btn btn-primary" data-act="apply" ${(pushed && !s.confirmed) || s.busy ? "disabled" : ""}>${s.busy ? "Applying…" : "Apply"}</button>
      </div>`);
  }

  async function startForm(op) {
    s.op = op;
    s.error = null;
    s.fields = {};
    if (op === "reword") s.fields.message = commit.body ? `${commit.subject}\n\n${commit.body}` : commit.subject;
    if (op === "author" || op === "date") {
      const d = new Date(commit.date * 1000);
      const local = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 19);
      // With emails hidden the page only has a placeholder token: start empty, and an empty field keeps the real one.
      s.fields = { name: commit.author, email: shownEmail(commit.email), changeDate: op === "date", date: local };
    }
    if (op === "squash") {
      try {
        const parent = (await api("commit", { rev: commit.parents[0] })).commit;
        const msg = (c) => (c.body ? `${c.subject}\n\n${c.body}` : c.subject);
        s.fields.message = `${msg(parent)}\n\n${msg(commit)}`;
      } catch {
        s.fields.message = commit.subject;
      }
    }
    s.step = "form";
    drawForm();
  }

  function readFields() {
    for (const el of dlg.querySelectorAll("[data-field]")) {
      const k = el.dataset.field;
      if (k === "branch") s.branch = el.value;
      else if (k === "confirm") s.confirmed = el.checked;
      else s.fields[k] = el.type === "checkbox" ? el.checked : el.value;
    }
  }

  async function preview() {
    readFields();
    const f = s.fields;
    const body = { op: s.op === "date" ? "author" : s.op, commit: commit.hash, branch: s.branch };
    if (s.op === "reword" || s.op === "squash") body.message = f.message;
    if (s.op === "author" || s.op === "date") {
      // Change date sends only the date; the server keeps the name and email. An empty email keeps the original.
      body.author = s.op === "date" ? {} : { name: f.name, ...(f.email ? { email: f.email } : {}) };
      if ((s.op === "date" || f.changeDate) && f.date) {
        const t = new Date(f.date).getTime();
        if (Number.isNaN(t)) {
          s.error = new Error("That date isn't valid");
          return drawForm();
        }
        body.author.date = Math.floor(t / 1000);
      } else if (s.op === "date") {
        s.error = new Error("Pick a date");
        return drawForm();
      }
    }
    s.busy = true;
    s.error = null;
    drawForm();
    try {
      s.preview = await api("edit/preview", {}, { method: "POST", body });
      s.confirmed = false;
      s.busy = false;
      s.step = "preview";
      drawPreview(null);
      const p = s.preview.plan;
      const files = await api("files", { from: p.oldTip, to: p.newTip }).catch(() => ({ files: [] }));
      if (s.step === "preview" && s.preview?.plan === p) drawPreview(files);
      s.files = files;
    } catch (err) {
      s.busy = false;
      s.error = err.conflicts?.length ? new Error(`${err.message} Conflicting files: ${err.conflicts.join(", ")}`) : err;
      drawForm();
    }
  }

  async function apply() {
    readFields();
    const p = s.preview.plan;
    s.busy = true;
    s.error = null;
    drawPreview(s.files ?? null);
    try {
      const res = await api("edit/apply", {}, { method: "POST", body: { token: s.preview.token, allowPushed: s.confirmed } });
      dlg.close();
      await app.afterEdit();
      toast(p.type === "revert" ? "Revert commit added" : "History rewritten. A backup was saved.", "success", 8000, {
        label: "Undo",
        onClick: () => undo(app, res.id),
      });
      // Show the commit that took this one's place.
      const replacement = p.rewritten.find((r) => r.old === commit.hash)?.new || (p.type === "revert" ? p.newTip : null);
      app.navigate(replacement ? `#/commit/${replacement}` : "#/");
    } catch (err) {
      s.busy = false;
      s.error = err;
      drawPreview(s.files ?? null);
    }
  }

  drawChoose();
}

/** Undo an edit by id, with a toast for the result. */
export async function undo(app, id, newBranch) {
  try {
    const res = await api("edit/undo", {}, { method: "POST", body: { id, newBranch } });
    await app.afterEdit();
    // An open commit pane would otherwise keep showing the undone (now orphaned) commit.
    if (location.hash.startsWith("#/commit/")) app.navigate(`#/commit/${res.newTip}`);
    toast(newBranch ? `Old timeline restored as ${res.branch}` : "Timeline restored", "success");
    return true;
  } catch (err) {
    toast(err.message, "error", 7000);
    return false;
  }
}

/** The "Edits by git-tm" section in the Reflog view: every edit with Undo, or restore as a new branch. */
export function mountBackups(container, app) {
  let restoring = null;

  async function render() {
    let backups;
    try {
      backups = (await api("edit/backups")).backups;
    } catch (err) {
      container.innerHTML = String(errorBox(err));
      return;
    }
    if (!backups.length) {
      container.innerHTML = String(html`<div class="edit-backups-empty muted small">Edits you make in edit mode show up here, ready to undo.</div>`);
      return;
    }
    const cleanSummary = (b) => {
      const s = b.summary || b.op;
      return b.op === "undo" ? s.replace(/^Undo:\s*/i, "") : s;
    };
    const opCls = (op) => (op === "undo" ? "undo" : op === "drop" ? "drop" : op === "revert" ? "revert" : "edit");

    container.innerHTML = String(html`
      <h2 class="edit-backups-title">Edits by git-tm</h2>
      <ul class="edit-backups-list">${backups.slice(0, 20).map((b) => html`<li>
        <div class="edit-backup-main">
          <div class="edit-backup-top">
            <span class="edit-backup-op op-${opCls(b.op)}">${b.op}</span>
            <span class="edit-backup-sum">${cleanSummary(b)}</span>
          </div>
          <div class="edit-backup-meta muted small" title="${fullDate(b.time)}">
            <span>${b.branch}</span>
            <span>·</span>
            <span>${relTime(b.time)}</span>
            ${b.oldTip && b.newTip ? html`<span>·</span>
              <a class="sha-link" href="#/commit/${b.oldTip}" title="Before: ${b.oldTip}">${b.oldTip.slice(0, 6)}</a>
              <span>→</span>
              <a class="sha-link" href="#/commit/${b.newTip}" title="After: ${b.newTip}">${b.newTip.slice(0, 6)}</a>` : ""}
          </div>
        </div>
        <div class="edit-backup-actions">
          ${b.canUndo
            ? html`<button class="btn btn-sm" data-undo="${b.id}" title="${b.op === "undo" ? `Redo: put ${b.branch} back to how it was before this undo` : `Undo: put ${b.branch} back to how it was before this edit`}">${b.op === "undo" ? "Redo" : "Undo"}</button>`
            : restoring === b.id
              ? html`<form class="edit-restore" data-restore="${b.id}">
                  <input name="branch" value="restore/${b.branch}-${b.id.slice(-4)}" aria-label="New branch name" autocomplete="off" />
                  <button class="btn btn-sm btn-primary">Create</button>
                  <button type="button" class="btn btn-sm btn-ghost" data-restore-cancel>Cancel</button></form>`
              : html`<button class="btn btn-sm btn-ghost" data-restore-open="${b.id}" title="${b.branch} has moved on — restore the old tip as a new branch">Restore as branch…</button>`}
        </div></li>`)}</ul>`);
  }

  container.onclick = async (e) => {
    const u = e.target.closest("[data-undo]");
    if (u) {
      u.disabled = true;
      if (!(await undo(app, u.dataset.undo))) u.disabled = false;
      return;
    }
    const open = e.target.closest("[data-restore-open]");
    if (open) {
      restoring = open.dataset.restoreOpen;
      await render();
      $(".edit-restore input", container)?.select();
      return;
    }
    if (e.target.closest("[data-restore-cancel]")) {
      restoring = null;
      await render();
    }
  };
  container.onsubmit = async (e) => {
    const form = e.target.closest("[data-restore]");
    if (!form) return;
    e.preventDefault();
    const name = form.elements.branch.value.trim();
    if (await undo(app, form.dataset.restore, name)) restoring = null;
  };

  render();
}

