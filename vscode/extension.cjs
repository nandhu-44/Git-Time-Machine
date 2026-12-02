"use strict";
// Git Time Machine for VS Code. The UI is src/public in a webview; its API calls come here over
// postMessage and run through the same createApiHandler() as the git-tm server. No port, no network
// listener, so it also works over Remote SSH, WSL and Codespaces (the extension runs next to git).

const vscode = require("vscode");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { pathToFileURL } = require("node:url");
const { renderWebviewHtml, fileHistoryQuery, isRequest, isEditModeEnabled } = require("./webview-html.cjs");

// In the packaged extension src/ sits next to this file; in this repository it is one level up.
const SRC_DIR = fs.existsSync(path.join(__dirname, "src", "index.js")) ? path.join(__dirname, "src") : path.join(__dirname, "..", "src");
const PUBLIC_DIR = path.join(SRC_DIR, "public");

/** @type {Promise<typeof import("../src/index.js")> | undefined} */
let corePromise;
const core = () => (corePromise ??= import(pathToFileURL(path.join(SRC_DIR, "index.js")).href));

/** Open panels by repository root. */
const panels = new Map();

function settings() {
  const c = vscode.workspace.getConfiguration("gitTm");
  // Edit mode comes from user (or remote machine) settings only: a cloned repository's
  // .vscode/settings.json must never be able to turn it on.
  return { edit: isEditModeEnabled(c.inspect("enableEditMode")), avatars: c.get("avatars", true) !== false };
}

async function makeHandler(repo) {
  const { createApiHandler } = await core();
  const { edit, avatars } = settings();
  return createApiHandler(repo, {
    edit,
    avatars,
    editOffMessage: "Edit mode is off. Turn on the gitTm.enableEditMode setting to change history.",
  });
}

async function openPanel(dir, query = "") {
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
    if (query) open.panel.webview.postMessage({ type: "query", query });
    return;
  }

  const panel = vscode.window.createWebviewPanel("gitTm", `Time Machine: ${path.basename(repo.root)}`, vscode.ViewColumn.Active, {
    enableScripts: true,
    retainContextWhenHidden: true,
    localResourceRoots: [vscode.Uri.file(PUBLIC_DIR), vscode.Uri.file(__dirname)],
  });
  panel.iconPath = vscode.Uri.file(path.join(PUBLIC_DIR, "logo.svg"));
  const entry = { panel, repo, handler: await makeHandler(repo), disposables: [] };
  panels.set(repo.root, entry);

  const webview = panel.webview;
  webview.html = renderWebviewHtml(fs.readFileSync(path.join(PUBLIC_DIR, "index.html"), "utf8"), {
    cspSource: webview.cspSource,
    nonce: crypto.randomBytes(18).toString("base64url"),
    assetBase: webview.asWebviewUri(vscode.Uri.file(PUBLIC_DIR)).toString(),
    bridgeSrc: webview.asWebviewUri(vscode.Uri.file(path.join(__dirname, "webview-bridge.js"))).toString(),
    initialQuery: query,
  });

  entry.disposables.push(
    webview.onDidReceiveMessage(async (msg) => {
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

async function cmdOpen(arg) {
  // From the Source Control title bar the argument is the SourceControl, with the repository root.
  const uri = arg?.rootUri instanceof vscode.Uri ? arg.rootUri : arg;
  const dir = await pickFolder(uri);
  if (dir) await openPanel(dir);
}

async function cmdOpenFileHistory(uri) {
  const target = uri instanceof vscode.Uri ? uri : vscode.window.activeTextEditor?.document.uri;
  if (!target || target.scheme !== "file") {
    vscode.window.showInformationMessage("Git Time Machine: pick a file to see its history.");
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
  const rel = path.relative(repo.root, target.fsPath);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return openPanel(repo.root);
  await openPanel(repo.root, fileHistoryQuery(rel));
}

function activate(context) {
  context.subscriptions.push(
    vscode.commands.registerCommand("gitTm.open", cmdOpen),
    vscode.commands.registerCommand("gitTm.openFileHistory", cmdOpenFileHistory),
    vscode.workspace.onDidChangeConfiguration(async (e) => {
      if (!e.affectsConfiguration("gitTm.enableEditMode") && !e.affectsConfiguration("gitTm.avatars")) return;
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
