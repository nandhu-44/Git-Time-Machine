"use strict";
// Git Time Machine for VS Code. The UI is src/public in a webview; its API calls come here over
// postMessage and run through the same createApiHandler() as the git-tm server. No port, no network
// listener, so it also works over Remote SSH, WSL and Codespaces (the extension runs next to git).

const vscode = require("vscode");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { pathToFileURL } = require("node:url");
const {
  renderWebviewHtml,
  fileHistoryQuery,
  isRequest,
  isOpenFileMessage,
  isEditModeEnabled,
  parsePorcelainBlameLine,
  formatInlineBlame,
  inlineBlameHoverMarkdown,
  HOVER_COMMANDS,
  isCommitId,
  resolveRepoFileReal,
  repoRelativePath,
} = require("./webview-html.cjs");

// In the packaged extension src/ sits next to this file; in this repository it is one level up.
const SRC_DIR = fs.existsSync(path.join(__dirname, "src", "index.js")) ? path.join(__dirname, "src") : path.join(__dirname, "..", "src");
const PUBLIC_DIR = path.join(SRC_DIR, "public");

/** @type {Promise<typeof import("../src/index.js")> | undefined} */
let corePromise;
const core = () => (corePromise ??= import(pathToFileURL(path.join(SRC_DIR, "index.js")).href));

/** Open panels by repository root. */
const panels = new Map();
/** The last file shown in a text editor, for commands run while a webview or panel has focus. */
let lastFileUri;

function settings() {
  const c = vscode.workspace.getConfiguration("gitTm");
  // Edit mode comes from user (or remote machine) settings only: a cloned repository's
  // .vscode/settings.json must never be able to turn it on.
  return {
    edit: isEditModeEnabled(c.inspect("enableEditMode")),
    avatars: c.get("avatars", true) !== false,
    emails: c.get("showEmails", true) !== false,
    showStatusBarItem: c.get("showStatusBarItem", true) !== false,
    inlineBlame: c.get("inlineBlame", false) === true,
  };
}

async function makeHandler(repo) {
  const { createApiHandler } = await core();
  const { edit, avatars, emails } = settings();
  return createApiHandler(repo, {
    edit,
    avatars,
    emails,
    editOffMessage: "Edit mode is off. Turn on the gitTm.enableEditMode setting to change history.",
  });
}

async function openRepoFileInEditor(repoRoot, relPath, line) {
  // resolveRepoFileReal also refuses symlinks that lead out of the repository.
  const full = resolveRepoFileReal(repoRoot, relPath);
  if (!full || !fs.existsSync(full)) {
    vscode.window.showInformationMessage(`Git Time Machine: ${relPath} does not exist in the working tree.`);
    return;
  }
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(full));
  const opts = Number.isInteger(line) && line >= 1 ? { selection: new vscode.Range(line - 1, 0, line - 1, 0) } : undefined;
  await vscode.window.showTextDocument(doc, opts);
}

async function openPanel(dir, { query = "", hash = "" } = {}) {
  const { openRepo } = await core();
  let repo;
  try {
    repo = await openRepo(dir);
  } catch (err) {
    vscode.window.showErrorMessage(`Git Time Machine: ${err.message}`);
    return;
  }

  const open = panels.get(repo.root);
  if (open) {
    open.panel.reveal();
    if (query) send(open, { type: "query", query });
    if (hash) send(open, { type: "navigate", hash });
    return;
  }

  const panel = vscode.window.createWebviewPanel("gitTm", `Time Machine: ${path.basename(repo.root)}`, vscode.ViewColumn.Active, {
    enableScripts: true,
    retainContextWhenHidden: true,
    localResourceRoots: [vscode.Uri.file(PUBLIC_DIR), vscode.Uri.file(__dirname)],
  });
  panel.iconPath = vscode.Uri.file(path.join(PUBLIC_DIR, "logo.svg"));
  // `ready` turns true when the page has its listeners; messages sent before that wait in `outbox`
  // (a File History request that arrives while the panel is still loading used to be lost).
  const entry = { panel, repo, handler: await makeHandler(repo), disposables: [], ready: false, outbox: [] };
  panels.set(repo.root, entry);

  const webview = panel.webview;
  webview.html = renderWebviewHtml(fs.readFileSync(path.join(PUBLIC_DIR, "index.html"), "utf8"), {
    cspSource: webview.cspSource,
    nonce: crypto.randomBytes(18).toString("base64url"),
    assetBase: webview.asWebviewUri(vscode.Uri.file(PUBLIC_DIR)).toString(),
    bridgeSrc: webview.asWebviewUri(vscode.Uri.file(path.join(__dirname, "webview-bridge.js"))).toString(),
    initialQuery: query,
    initialHash: hash,
  });

  entry.disposables.push(
    webview.onDidReceiveMessage(async (msg) => {
      if (msg && msg.type === "ready") {
        entry.ready = true;
        for (const m of entry.outbox.splice(0)) webview.postMessage(m);
        return;
      }
      if (isOpenFileMessage(msg)) {
        await openRepoFileInEditor(repo.root, msg.path, msg.line);
        return;
      }
      if (!isRequest(msg)) return;
      const res = await entry.handler.handle({ method: msg.method, path: msg.path, query: msg.query || "", body: msg.body });
      // The panel may have closed while git was running.
      if (panels.get(repo.root) === entry) webview.postMessage({ type: "response", id: msg.id, status: res.status, data: res.data });
    }),
    panel.onDidDispose(() => {
      for (const d of entry.disposables) d.dispose();
      if (panels.get(repo.root) === entry) panels.delete(repo.root);
    }),
  );
}

/** Post to a panel's page now, or as soon as it has loaded. */
function send(entry, msg) {
  if (entry.ready) entry.panel.webview.postMessage(msg);
  else entry.outbox.push(msg);
}

/**
 * The file a command should act on: the given URI, else the focused editor tab. Falls back to the tab
 * (not activeTextEditor) so it also works when a diff or the Git Time Machine panel itself has focus,
 * and maps VS Code's git: URIs (the left side of a diff) back to the file.
 */
function targetFile(uri) {
  const pick = (u) => {
    if (!(u instanceof vscode.Uri)) return undefined;
    if (u.scheme === "file") return u;
    if (u.scheme === "git") {
      try {
        const p = JSON.parse(u.query).path;
        if (typeof p === "string" && p) return vscode.Uri.file(p);
      } catch {
        /* not a git: URI from the built-in Git extension */
      }
    }
    return undefined;
  };
  const input = vscode.window.tabGroups?.activeTabGroup?.activeTab?.input;
  return (
    pick(uri) ||
    pick(vscode.window.activeTextEditor?.document.uri) ||
    pick(input?.uri) ||
    pick(input?.modified) ||
    pick(lastFileUri)
  );
}

/** The folder to open: the given one, the only workspace folder, or one picked from a list. */
async function pickFolder(uri) {
  if (uri instanceof vscode.Uri && uri.scheme === "file") return uri.fsPath;
  const folders = (vscode.workspace.workspaceFolders || []).filter((f) => f.uri.scheme === "file");
  if (!folders.length) {
    const active = vscode.window.activeTextEditor?.document.uri;
    if (active?.scheme === "file") return path.dirname(active.fsPath);
    vscode.window.showInformationMessage("Git Time Machine: open a folder with a Git repository first.");
    return undefined;
  }
  if (folders.length === 1) return folders[0].uri.fsPath;
  const pick = await vscode.window.showQuickPick(
    folders.map((f) => ({ label: f.name, description: f.uri.fsPath, folder: f })),
    { placeHolder: "Open Git Time Machine for which folder?" },
  );
  return pick?.folder.uri.fsPath;
}

async function cmdOpen(arg, hash = "") {
  // From the Source Control title bar the argument is the SourceControl, with the repository root.
  const uri = arg?.rootUri instanceof vscode.Uri ? arg.rootUri : arg;
  const dir = await pickFolder(uri);
  if (dir) await openPanel(dir, { hash });
}

async function cmdOpenFileHistory(uri) {
  const target = targetFile(uri);
  if (!target) {
    vscode.window.showInformationMessage("Git Time Machine: open or select a file to see its history.");
    return;
  }
  const { openRepo } = await core();
  let repo;
  try {
    repo = await openRepo(path.dirname(target.fsPath));
  } catch (err) {
    vscode.window.showErrorMessage(`Git Time Machine: ${err.message}`);
    return;
  }
  // Compare real paths: git reports the repository root with symlinks resolved (macOS /private/tmp,
  // a workspace opened through a link), so a plain path.relative() pointed outside the repository and
  // the panel opened unfiltered.
  const rel = repoRelativePath(repo.root, target.fsPath);
  if (!rel) {
    vscode.window.showInformationMessage(`Git Time Machine: ${path.basename(target.fsPath)} is not inside ${path.basename(repo.root)}.`);
    return openPanel(repo.root);
  }
  await openPanel(repo.root, { query: fileHistoryQuery(rel) });
}

async function cmdOpenCommit(arg) {
  if (!arg || typeof arg !== "object") return;
  const { root, hash } = arg;
  if (typeof root !== "string" || !isCommitId(hash)) return;
  await openPanel(root, { hash: `#/commit/${hash}` });
}

/** Activity Bar sidebar quick-launch tree so Git Time Machine is always one click away. */
function createLauncherProvider() {
  const emitter = new vscode.EventEmitter();
  const makeItem = (label, description, icon, command) => {
    const item = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.None);
    item.description = description;
    item.iconPath = new vscode.ThemeIcon(icon);
    item.command = { command, title: label };
    return item;
  };
  return {
    onDidChangeTreeData: emitter.event,
    refresh: () => emitter.fire(),
    dispose: () => emitter.dispose(),
    getTreeItem: (item) => item,
    getChildren: () => {
      const { edit } = settings();
      return [
        makeItem("History & Commit Graph", "Browse branches & diffs", "git-commit", "gitTm.open"),
        makeItem("Compare & Time Travel", "Step between two commits", "git-compare", "gitTm.openCompare"),
        makeItem("Reflog Recovery", "Find lost commits", "history", "gitTm.openReflog"),
        makeItem("Repository Insights", "Activity & contributors", "graph", "gitTm.openInsights"),
        makeItem("Active File History", "Filter by current file", "file-code", "gitTm.openFileHistory"),
        makeItem(edit ? "Mode: Edit mode" : "Mode: Read-only", "Configure settings", edit ? "edit" : "lock", "gitTm.openSettings"),
      ];
    },
  };
}

/** Subtle inline blame annotation on the active editor line with hover links into Git Time Machine. */
function createInlineBlameController() {
  const deco = vscode.window.createTextEditorDecorationType({
    after: {
      color: new vscode.ThemeColor("editorCodeLens.foreground"),
      margin: "0 0 0 2.5em",
      fontStyle: "normal",
    },
    rangeBehavior: vscode.DecorationRangeBehavior.ClosedOpen,
  });

  const repoCache = new Map();
  let timer = null;
  let seq = 0;

  async function findRepoRoot(dir) {
    if (repoCache.has(dir)) return repoCache.get(dir);
    try {
      const { openRepo } = await core();
      const r = await openRepo(dir);
      repoCache.set(dir, r.root);
      return r.root;
    } catch {
      repoCache.set(dir, null);
      return null;
    }
  }

  function clear(editor) {
    if (editor) editor.setDecorations(deco, []);
  }

  async function update(editor) {
    const my = ++seq;
    if (!editor || editor.document.uri.scheme !== "file" || !settings().inlineBlame) {
      clear(editor);
      return;
    }
    const lineNum = editor.selection.active.line + 1;
    const fsPath = editor.document.uri.fsPath;
    const root = await findRepoRoot(path.dirname(fsPath));
    if (my !== seq || !root) {
      clear(editor);
      return;
    }
    const rel = path.relative(root, fsPath).split("\\").join("/");
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
      clear(editor);
      return;
    }
    let out;
    try {
      const { git } = await core();
      // --contents - blames the editor's text, so unsaved edits don't shift the line to another commit.
      out = await git(root, ["blame", "-L", `${lineNum},${lineNum}`, "--porcelain", "--contents", "-", "--", rel], {
        input: editor.document.getText(),
        timeout: 5000,
      });
    } catch {
      clear(editor);
      return;
    }
    if (my !== seq || vscode.window.activeTextEditor !== editor) return;
    const info = parsePorcelainBlameLine(out);
    if (!info) {
      clear(editor);
      return;
    }
    const text = formatInlineBlame(info);
    const lineIdx = lineNum - 1;
    if (lineIdx >= editor.document.lineCount) {
      clear(editor);
      return;
    }
    const endCol = editor.document.lineAt(lineIdx).range.end.character;
    const range = new vscode.Range(lineIdx, endCol, lineIdx, endCol);

    const md = new vscode.MarkdownString(
      inlineBlameHoverMarkdown(info, {
        root,
        fileUri: editor.document.uri,
        dateText: info.time ? new Date(info.time * 1000).toLocaleString() : "",
      }),
      true,
    );
    // Trust only our own two commands: commit authors and subjects come from whoever made the commit.
    md.isTrusted = { enabledCommands: HOVER_COMMANDS };

    editor.setDecorations(deco, [
      {
        range,
        hoverMessage: md,
        renderOptions: { after: { contentText: `   ${text}` } },
      },
    ]);
  }

  function schedule(editor) {
    if (timer) clearTimeout(timer);
    if (!editor || !settings().inlineBlame) {
      clear(editor);
      return;
    }
    timer = setTimeout(() => update(editor), 180);
  }

  return {
    schedule,
    refresh() {
      const ed = vscode.window.activeTextEditor;
      if (!settings().inlineBlame) {
        for (const e of vscode.window.visibleTextEditors) clear(e);
      } else {
        schedule(ed);
      }
    },
    dispose() {
      if (timer) clearTimeout(timer);
      deco.dispose();
    },
  };
}

function activate(context) {
  const launcher = createLauncherProvider();
  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  statusBar.text = "$(history) Git TM";
  statusBar.tooltip = "Open Git Time Machine";
  statusBar.command = "gitTm.open";
  const syncStatusBar = () => (settings().showStatusBarItem ? statusBar.show() : statusBar.hide());
  syncStatusBar();

  const blame = createInlineBlameController();
  blame.schedule(vscode.window.activeTextEditor);

  context.subscriptions.push(
    statusBar,
    launcher,
    blame,
    vscode.window.registerTreeDataProvider("gitTm.launcher", launcher),
    vscode.window.registerTreeDataProvider("gitTm.scmLauncher", launcher),
    vscode.commands.registerCommand("gitTm.open", (arg) => cmdOpen(arg, "")),
    vscode.commands.registerCommand("gitTm.openCompare", (arg) => cmdOpen(arg, "#/compare")),
    vscode.commands.registerCommand("gitTm.openReflog", (arg) => cmdOpen(arg, "#/reflog")),
    vscode.commands.registerCommand("gitTm.openInsights", (arg) => cmdOpen(arg, "#/insights")),
    vscode.commands.registerCommand("gitTm.openFileHistory", cmdOpenFileHistory),
    vscode.commands.registerCommand("gitTm.openCommit", cmdOpenCommit),
    vscode.commands.registerCommand("gitTm.openSettings", () => vscode.commands.executeCommand("workbench.action.openSettings", "@ext:nandhu-44.git-tm")),
    vscode.window.onDidChangeActiveTextEditor((ed) => {
      if (ed?.document.uri.scheme === "file") lastFileUri = ed.document.uri;
      blame.schedule(ed);
    }),
    vscode.window.onDidChangeTextEditorSelection((e) => blame.schedule(e.textEditor)),
    vscode.workspace.onDidSaveTextDocument((doc) => {
      if (vscode.window.activeTextEditor?.document === doc) blame.schedule(vscode.window.activeTextEditor);
    }),
    vscode.workspace.onDidChangeConfiguration(async (e) => {
      if (e.affectsConfiguration("gitTm.showStatusBarItem")) syncStatusBar();
      if (e.affectsConfiguration("gitTm.inlineBlame")) blame.refresh();
      if (e.affectsConfiguration("gitTm.enableEditMode")) launcher.refresh();
      if (!["gitTm.enableEditMode", "gitTm.avatars", "gitTm.showEmails"].some((k) => e.affectsConfiguration(k))) return;
      for (const entry of panels.values()) {
        entry.handler = await makeHandler(entry.repo);
        entry.panel.webview.postMessage({ type: "refresh" }); // banner, Edit buttons and avatars update in place
      }
    }),
  );
}

function deactivate() {
  for (const entry of [...panels.values()]) entry.panel.dispose();
  panels.clear();
}

module.exports = { activate, deactivate };
