// Git commands for a commit, to copy or (in VS Code) type into a terminal. git-tm never runs them,
// so read-only mode stays read-only; edit mode does the same things itself, with a preview and undo.

import { api, html, raw, icons, short, copyText, toast } from "./ui.js";

/** One shell word: as is when it's plain, single-quoted otherwise (branch names may contain $, ;, & …). */
export function shellArg(s) {
  const str = String(s);
  return /^[A-Za-z0-9._/@{}+-]+$/.test(str) ? str : `'${str.replace(/'/g, `'\\''`)}'`;
}

/** Commands that act on a commit: switch to it or a branch at it, start a branch, tag, cherry-pick, revert. */
export function gitCommands(commit, { currentBranch = null, onCurrentBranch = false } = {}) {
  const sha = commit.hash;
  const local = (commit.refs || [])
    .filter((r) => r.type === "branch" || r.type === "head")
    .map((r) => r.name)
    .filter((b) => b !== currentBranch);
  const cmds = local.map((b) => ({ cmd: `git switch ${shellArg(b)}`, note: `Switch to branch ${b}` }));
  cmds.push({ cmd: `git switch --detach ${sha}`, note: "Look around at this commit (detached HEAD)" });
  cmds.push({ cmd: `git switch -c new-branch ${sha}`, note: "Start a branch here and switch to it (rename new-branch first)" });
  cmds.push({ cmd: `git tag new-tag ${sha}`, note: "Tag this commit (rename new-tag first)" });
  if ((commit.parents || []).length === 1) {
    if (currentBranch && !onCurrentBranch) cmds.push({ cmd: `git cherry-pick -x ${sha}`, note: `Copy this commit onto ${currentBranch}` });
    cmds.push({ cmd: `git revert ${sha}`, note: "Add a commit that undoes this one" });
  }
  return cmds;
}

function dialogEl() {
  let dlg = document.getElementById("cmd-dialog");
  if (!dlg) {
    dlg = document.createElement("dialog");
    dlg.id = "cmd-dialog";
    dlg.className = "edit-dialog";
    dlg.setAttribute("aria-labelledby", "cmd-title");
    document.body.append(dlg);
  }
  return dlg;
}

/** Show the commands for a commit in a small dialog. */
export async function openCommands(app, commit) {
  const dlg = dialogEl();
  const currentBranch = app.repo?.branch || null;
  // Cherry-picking only makes sense for a commit that isn't on the current branch yet.
  const onCurrentBranch = currentBranch ? await api("contains", { rev: commit.hash }).then((r) => r.branches.includes(currentBranch), () => false) : false;
  const cmds = gitCommands(commit, { currentBranch, onCurrentBranch });
  const terminal = typeof globalThis.gitTmBridge?.typeInTerminal === "function";
  dlg.innerHTML = String(html`
    <div class="edit-head">
      <h2 id="cmd-title">Git commands</h2>
      <span class="sha-pill" title="${commit.hash}">${short(commit.hash)}</span>
      <span class="edit-subject">${commit.subject}</span>
    </div>
    <p class="muted small">git-tm ${app.repo?.edit ? "can do these with a preview and undo from Edit, or you can" : "stays read-only:"} copy a command to run it yourself${terminal ? ", or type it into a terminal for this repository (nothing runs until you press Enter)" : ""}.</p>
    <div class="rescue-cmds">${cmds.map(
      (c, i) => html`<div class="rescue-cmd">
        <div class="rescue-line"><code>${c.cmd}</code>
          <span class="cmd-btns">
            <button class="btn btn-sm" data-copy="${i}">${raw(icons.copy)} Copy</button>
            ${terminal ? html`<button class="btn btn-sm" data-terminal="${i}" title="Type it into a terminal. Nothing runs until you press Enter.">Terminal</button>` : ""}
          </span>
        </div>
        <span class="muted small">${c.note}</span>
      </div>`,
    )}</div>
    <div class="edit-actions"><span class="spacer"></span><button class="btn" data-act="close">Close</button></div>`);
  dlg.onclick = (e) => {
    if (e.target === dlg || e.target.closest("[data-act=close]")) return dlg.close();
    const copy = e.target.closest("[data-copy]");
    if (copy) return copyText(cmds[Number(copy.dataset.copy)].cmd, "Command copied");
    const term = e.target.closest("[data-terminal]");
    if (term) {
      globalThis.gitTmBridge.typeInTerminal(cmds[Number(term.dataset.terminal)].cmd);
      dlg.close();
      toast("Typed into the terminal. Check it, then press Enter to run it.", "info", 5000);
    }
  };
  if (!dlg.open) dlg.showModal();
}
