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
  lineHistoryHash,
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
  isOpenDiffMessage,
  diffSides,
  isTerminalCommand,
  shortAge,
  escapeMarkdown,
} = require("./webview-html.cjs");
const { mapLineRange } = require("./line-map.cjs");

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

// ------------------------------------------------------------------ native diffs

/** Content of files at a revision for VS Code's diff editor: gittm:/<path>?{"root","rev"} */
const DIFF_SCHEME = "gittm";
/** Repositories the diff provider may read: ones Git Time Machine opened, plus workspace folders. */
const diffRoots = new Set();
const repoCache = new Map();

function repoFor(root) {
  if (!repoCache.has(root)) {
    const opening = core()
      .then(({ openRepo }) => openRepo(root))
      .catch((err) => {
        repoCache.delete(root); // not a repository (yet): try again next time
        throw err;
      });
    repoCache.set(root, opening);
  }
  return repoCache.get(root);
}

function gitTmUri(root, rev, relPath) {
  return vscode.Uri.from({ scheme: DIFF_SCHEME, path: `/${relPath}`, query: JSON.stringify({ root, rev }) });
}

/** May the diff provider read this repository? Only ones Git Time Machine opened, or a workspace folder's own. */
async function allowedRoot(root) {
  if (diffRoots.has(root)) return true;
  for (const f of vscode.workspace.workspaceFolders || []) {
    if (f.uri.scheme !== "file") continue;
    try {
      if ((await repoFor(f.uri.fsPath)).root === root) return true;
    } catch {
      /* not a repository */
    }
  }
  return false;
}

const diffContentProvider = {
  async provideTextDocumentContent(uri) {
    let q;
    try {
      q = JSON.parse(uri.query);
    } catch {
      return "";
    }
    const rel = uri.path.replace(/^\//, "");
    if (typeof q?.root !== "string" || typeof q.rev !== "string" || !q.rev) return "";
    try {
      const repo = await repoFor(q.root);
      // A gittm: link could come from anywhere (a Markdown file, another extension): read only allowed repositories.
      if (!(await allowedRoot(repo.root))) return "Open this diff from Git Time Machine to see it.";
      const b = await repo.blob(q.rev, rel);
      if (b.binary) return `Binary file (${b.size} bytes), not shown.`;
      return b.truncated ? `${b.content}\n\n… (truncated: the file is larger than 2 MB)` : b.content;
    } catch (err) {
      return `Could not read ${rel} at ${q.rev.slice(0, 12)}: ${err.message}`;
    }
  },
};

/** Open one file of a comparison in VS Code's own diff editor. */
async function openNativeDiff(repo, msg) {
  const { WORKTREE } = await core();
  diffRoots.add(repo.root);
  const { left, right } = diffSides(msg, { worktree: WORKTREE });
  const uriFor = (side) => {
    if (side.rev === "file") {
      // The working tree side is the real file, so the diff is editable like VS Code's own.
      const full = resolveRepoFileReal(repo.root, side.path);
      return full ? vscode.Uri.file(full) : gitTmUri(repo.root, "", side.path);
    }
    return gitTmUri(repo.root, side.rev, side.path);
  };
  const label = (rev) => (!rev ? "empty" : rev === WORKTREE ? "working tree" : /^[0-9a-f]{40,64}$/i.test(rev) ? rev.slice(0, 7) : rev);
  const title = `${path.basename(msg.path)} (${label(msg.from)} ↔ ${label(msg.to)})`;
  await vscode.commands.executeCommand("vscode.diff", uriFor(left), uriFor(right), title, { preview: true });
}

/** One terminal per repository, started in its root, for the "Terminal" buttons on Git commands. */
const terminals = new Map();
function repoTerminal(root) {
  const open = terminals.get(root);
  if (open && open.exitStatus === undefined && vscode.window.terminals.includes(open)) return open;
  const t = vscode.window.createTerminal({ name: `Git: ${path.basename(root)}`, cwd: root });
  terminals.set(root, t);
  return t;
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

  const panel = vscode.window.createWebviewPanel("gitTm", panelTitle(repo), vscode.ViewColumn.Active, { ...webviewOptions(), retainContextWhenHidden: true });
  await setupPanel(panel, repo, { query, hash });
}

const panelTitle = (repo) => `Time Machine: ${path.basename(repo.root)}`;
const webviewOptions = () => ({ enableScripts: true, localResourceRoots: [vscode.Uri.file(PUBLIC_DIR), vscode.Uri.file(__dirname)] });

/** Bring back a Git Time Machine tab after VS Code restarts (its page saved { root, hash }). */
const panelSerializer = {
  async deserializeWebviewPanel(panel, state) {
    const root = typeof state?.root === "string" ? state.root : "";
    const hash = typeof state?.hash === "string" && state.hash.startsWith("#/") ? state.hash : "";
    let repo;
    try {
      repo = root ? await (await core()).openRepo(root) : null;
    } catch {
      repo = null;
    }
    if (!repo || panels.has(repo.root)) {
      panel.dispose(); // the repository is gone, or it's already open in another tab
      return;
    }
    panel.title = panelTitle(repo);
    panel.webview.options = webviewOptions();
    await setupPanel(panel, repo, { hash });
  },
};

/** Fill a webview panel with Git Time Machine for one repository and connect its messages. */
// (Used for new tabs and for tabs VS Code restores after a restart.)
async function setupPanel(panel, repo, { query = "", hash = "" } = {}) {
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
    root: repo.root,
  });

  entry.disposables.push(
    webview.onDidReceiveMessage(async (msg) => {
      if (msg && msg.type === "ready") {
        entry.ready = true;
        for (const m of entry.outbox.splice(0)) webview.postMessage(m);
        if (gitWatcher.live) webview.postMessage({ type: "live" });
        return;
      }
      if (isOpenFileMessage(msg)) {
        await openRepoFileInEditor(repo.root, msg.path, msg.line);
        return;
      }
      if (msg && msg.type === "typeInTerminal") {
        if (!isTerminalCommand(msg)) {
          vscode.window.showWarningMessage("Git Time Machine: copy this command instead; it has characters that aren't safe to type into a terminal.");
          return;
        }
        const t = repoTerminal(repo.root);
        t.show();
        t.sendText(msg.cmd, false); // typed, not run: the user presses Enter
        return;
      }
      if (isOpenDiffMessage(msg)) {
        await openNativeDiff(repo, msg).catch((err) => vscode.window.showErrorMessage(`Git Time Machine: ${err.message}`));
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

// ------------------------------------------------------------------ live updates

/**
 * Listens to VS Code's built-in Git extension and tells open panels when their repository changes
 * (commits, checkouts, staging, fetches), so the page refreshes at once instead of on its next poll.
 */
const gitWatcher = {
  live: false,
  timers: new Map(),
  async start(context) {
    const ext = vscode.extensions.getExtension("vscode.git");
    if (!ext) return;
    let api;
    try {
      api = (ext.isActive ? ext.exports : await ext.activate()).getAPI(1);
    } catch {
      return; // Git integration disabled: the page keeps polling
    }
    const watch = (r) => context.subscriptions.push(r.state.onDidChange(() => this.changed(r.rootUri.fsPath)));
    api.repositories.forEach(watch);
    context.subscriptions.push(api.onDidOpenRepository(watch));
    this.live = true;
    for (const entry of panels.values()) if (entry.ready) entry.panel.webview.postMessage({ type: "live" });
  },
  onChange: null,
  changed(root) {
    this.onChange?.(root);
    for (const entry of panels.values()) {
      if (!sameReal(root, entry.repo.root)) continue;
      // Git reports several state changes per operation; one refresh is enough.
      clearTimeout(this.timers.get(entry));
      this.timers.set(entry, setTimeout(() => send(entry, { type: "changed" }), 300));
    }
  },
};

function sameReal(a, b) {
  const real = (p) => {
    try {
      return fs.realpathSync.native(p);
    } catch {
      return path.resolve(p);
    }
  };
  return path.relative(real(a), real(b)) === "";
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

// Not awaited: a message's promise only settles when it's dismissed.
const say = (msg) => void vscode.window.showInformationMessage(`Git Time Machine: ${msg}`);

/** The editor's selection as 1-based lines; a selection of whole lines ends before the next line. */
function selectedLines(editor) {
  const sel = editor.selection;
  const start = sel.start.line + 1;
  let end = sel.end.line + 1;
  if (sel.end.character === 0 && end > start) end--;
  return { start, end };
}

/** The history of the lines selected in the editor, or of editor line `line` (from the inline blame hover). */
async function cmdOpenLineHistory(_uri, line) {
  const editor = vscode.window.activeTextEditor;
  const doc = editor?.document;
  if (!doc || doc.uri.scheme !== "file") return say("select some lines in a file to see their history.");
  const { start, end } = Number.isSafeInteger(line) && line >= 1 && line <= doc.lineCount ? { start: line, end: line } : selectedLines(editor);
  await openHistoryOfLines(doc, start, end);
}

/**
 * Function history: line history over the whole function (or class) around the cursor, as
 * git log -L :name:file does. The language's own symbols find it when the language has any; the web
 * UI's heuristic (src/public/js/functions.js) does otherwise.
 */
async function cmdOpenFunctionHistory() {
  const editor = vscode.window.activeTextEditor;
  const doc = editor?.document;
  if (!doc || doc.uri.scheme !== "file") return say("put the cursor in a function to see its history.");
  const { start, end } = selectedLines(editor);
  const fn = (await symbolAround(doc, start, end)) || (await heuristicFunction(doc, start, end));
  if (!fn) return say("there's no function around the cursor. To follow some lines instead, select them and use Open Line History.");
  await openHistoryOfLines(doc, fn.start, fn.end, fn.label);
}

const FUNCTION_KINDS = () => new Set([vscode.SymbolKind.Function, vscode.SymbolKind.Method, vscode.SymbolKind.Constructor]);
const CLASS_KINDS = () => new Set([vscode.SymbolKind.Class, vscode.SymbolKind.Struct, vscode.SymbolKind.Interface, vscode.SymbolKind.Enum]);

/** The innermost function (else class) symbol holding lines start..end, as { start, end, label }. */
async function symbolAround(doc, start, end) {
  let symbols;
  try {
    symbols = await vscode.commands.executeCommand("vscode.executeDocumentSymbolProvider", doc.uri);
  } catch {
    return null;
  }
  if (!Array.isArray(symbols) || !symbols.length) return null;
  const fnKinds = FUNCTION_KINDS();
  const classKinds = CLASS_KINDS();
  let fn = null;
  let cls = null;
  const visit = (list) => {
    for (const sym of list) {
      const range = sym.range || sym.location?.range;
      if (!range || range.start.line + 1 > start || range.end.line + 1 < end) continue;
      const lines = { start: range.start.line + 1, end: range.end.line + 1 };
      // TypeScript reports `const f = () => {}` as a variable: count it when it holds a function.
      const isFn = fnKinds.has(sym.kind) || ([vscode.SymbolKind.Variable, vscode.SymbolKind.Constant].includes(sym.kind) && lines.end > lines.start && /=>|\bfunction\b/.test(doc.lineAt(range.start.line).text));
      // Children are inside their parent, so the last match is the innermost.
      if (isFn) fn = { ...lines, label: `${sym.name.replace(/\(.*$/, "")}()` };
      else if (classKinds.has(sym.kind)) cls = { ...lines, label: `class ${sym.name}` };
      if (sym.children?.length) visit(sym.children);
    }
  };
  visit(symbols);
  return fn || cls;
}

/** The web UI's guess at the function around the lines, for languages without symbols. */
async function heuristicFunction(doc, start, end) {
  const { enclosingFunction } = await import(pathToFileURL(path.join(PUBLIC_DIR, "js", "functions.js")).href);
  const fn = enclosingFunction(doc.getText().split(/\r?\n/), doc.uri.fsPath.split(path.sep).join("/"), start, end);
  return fn && { start: fn.start, end: fn.end, label: fn.label };
}

/**
 * Open the history of editor lines start..end. git log -L counts lines in a commit, so the lines are
 * first found in the last commit's copy of the file: an uncommitted edit above them would otherwise
 * make it follow the wrong lines. `fn` names the function they are, for the page's title.
 */
async function openHistoryOfLines(doc, start, end, fn = null) {
  const name = path.basename(doc.uri.fsPath);
  const { openRepo, git } = await core();
  let repo;
  try {
    repo = await openRepo(path.dirname(doc.uri.fsPath));
  } catch (err) {
    vscode.window.showErrorMessage(`Git Time Machine: ${err.message}`);
    return;
  }
  const rel = repoRelativePath(repo.root, doc.uri.fsPath);
  if (!rel) return say(`${name} is not inside ${path.basename(repo.root)}.`);
  let head;
  let blob;
  try {
    head = await repo.resolve("HEAD");
  } catch {
    return say(`${path.basename(repo.root)} has no commits yet, so ${name} has no history.`);
  }
  try {
    blob = await repo.blob(head, rel);
  } catch {
    return say(`${name} isn't in the last commit yet, so its lines have no history.`);
  }
  if (blob.binary) return say(`${name} is a binary file.`);
  // blob() stops at 2 MB; matching lines needs the whole file.
  const committed = blob.truncated ? await git(repo.root, ["cat-file", "blob", `${head}:${rel}`]) : blob.content;
  const one = start === end;
  const mapped = mapLineRange(committed, doc.getText(), start, end);
  if (mapped === undefined) {
    return say(`${name} changed too much since the last commit to find these lines in it. Commit your changes first, or pick the lines in the file in Git Time Machine.`);
  }
  if (!mapped) {
    if (fn) return say(`${fn} isn't committed yet, so it has no history.`);
    return say(`${one ? "This line isn't" : "These lines aren't"} committed yet, so ${one ? "it has" : "they have"} no history.`);
  }
  const local = mapped.start !== start || mapped.end !== end ? { start, end } : null;
  await openPanel(repo.root, { hash: lineHistoryHash({ rev: head, path: rel, ...mapped, local, fn }) });
}

async function cmdOpenCommit(arg) {
  if (!arg || typeof arg !== "object") return;
  const { root, hash } = arg;
  if (typeof root !== "string" || !isCommitId(hash)) return;
  await openPanel(root, { hash: `#/commit/${hash}` });
}

// ------------------------------------------------------------------ sidebar views

/** An empty tree: the view shows its welcome content (native buttons) instead. */
const emptyTree = { getChildren: () => [], getTreeItem: (item) => item };

/** The Git repositories of the workspace folders, without duplicates. */
async function workspaceRepos() {
  const repos = [];
  for (const f of vscode.workspace.workspaceFolders || []) {
    if (f.uri.scheme !== "file") continue;
    try {
      const repo = await repoFor(f.uri.fsPath);
      if (!repos.some((r) => r.root === repo.root)) repos.push(repo);
    } catch {
      /* not a repository */
    }
  }
  return repos;
}

/**
 * A sidebar tree of items per repository (Recent Commits, Stashes). With one repository the items
 * are listed directly; with several, each repository is a group.
 */
function createRepoTree(itemsFor) {
  const emitter = new vscode.EventEmitter();
  return {
    onDidChangeTreeData: emitter.event,
    refresh: () => emitter.fire(),
    dispose: () => emitter.dispose(),
    getTreeItem: (node) => node.item,
    async getChildren(node) {
      if (node?.repo) return itemsFor(node.repo);
      const repos = await workspaceRepos();
      if (repos.length === 1) return itemsFor(repos[0]);
      return repos.map((repo) => {
        const item = new vscode.TreeItem(path.basename(repo.root), vscode.TreeItemCollapsibleState.Expanded);
        item.iconPath = new vscode.ThemeIcon("repo");
        item.tooltip = repo.root;
        return { item, repo };
      });
    },
  };
}

const openCommitCommand = (repo, hash, title) => ({ command: "gitTm.openCommit", title, arguments: [{ root: repo.root, hash }] });

/** Recent Commits: the current branch's latest commits; each opens in Git Time Machine. */
async function commitItems(repo) {
  let commits = [];
  try {
    ({ commits } = await repo.log({ ref: "HEAD", limit: 50 }));
  } catch {
    return []; // no commits yet
  }
  return commits.map((c) => {
    const item = new vscode.TreeItem(c.subject || "(no message)", vscode.TreeItemCollapsibleState.None);
    const refs = c.refs.filter((r) => r.type !== "remote" && r.type !== "detached").map((r) => r.name);
    item.description = `${refs.length ? `${refs.join(", ")} · ` : ""}${c.author}, ${shortAge(c.date)}`;
    // Commit authors and subjects come from whoever made the commit: escaped, and the tooltip is untrusted.
    item.tooltip = new vscode.MarkdownString(`**${escapeMarkdown(c.subject)}**\n\n${escapeMarkdown(c.author)} · ${escapeMarkdown(new Date(c.date * 1000).toLocaleString())}\n\n\`${c.hash.slice(0, 7)}\``);
    item.iconPath = new vscode.ThemeIcon(c.parents.length > 1 ? "git-merge" : "git-commit");
    item.command = openCommitCommand(repo, c.hash, "Open commit");
    item.contextValue = "gitTm.commit";
    return { item };
  });
}

/** Stashes: each opens as a commit compared with where it was made. */
async function stashItems(repo) {
  const [{ stashes }, { stashLabel }] = await Promise.all([repo.info(), import(pathToFileURL(path.join(PUBLIC_DIR, "js", "ui.js")).href)]);
  return stashes.map((st) => {
    const l = stashLabel(st.message);
    const item = new vscode.TreeItem(l.wip ? `WIP: ${l.text}` : l.text, vscode.TreeItemCollapsibleState.None);
    item.description = `${st.ref}${l.branch ? ` · ${l.branch}` : ""} · ${shortAge(st.date)}`;
    item.tooltip = `${st.ref}: ${st.message}`;
    item.iconPath = new vscode.ThemeIcon("archive");
    item.command = openCommitCommand(repo, st.hash, "Open stash");
    return { item };
  });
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
        line: lineNum,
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
  const commitsTree = createRepoTree(commitItems);
  const stashesTree = createRepoTree(stashItems);
  let viewTimer;
  const refreshViews = () => {
    clearTimeout(viewTimer);
    viewTimer = setTimeout(() => {
      commitsTree.refresh();
      stashesTree.refresh();
    }, 400);
  };
  gitWatcher.onChange = refreshViews;
  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  statusBar.text = "$(history) Git TM";
  statusBar.tooltip = "Open Git Time Machine";
  statusBar.command = "gitTm.open";
  const syncStatusBar = () => (settings().showStatusBarItem ? statusBar.show() : statusBar.hide());
  syncStatusBar();

  const blame = createInlineBlameController();
  blame.schedule(vscode.window.activeTextEditor);
  gitWatcher.start(context);

  context.subscriptions.push(
    statusBar,
    commitsTree,
    stashesTree,
    blame,
    vscode.workspace.registerTextDocumentContentProvider(DIFF_SCHEME, diffContentProvider),
    vscode.window.registerWebviewPanelSerializer("gitTm", panelSerializer),
    vscode.window.registerTreeDataProvider("gitTm.launcher", emptyTree),
    vscode.window.registerTreeDataProvider("gitTm.scmLauncher", emptyTree),
    vscode.window.registerTreeDataProvider("gitTm.commits", commitsTree),
    vscode.window.registerTreeDataProvider("gitTm.stashes", stashesTree),
    vscode.commands.registerCommand("gitTm.refreshViews", () => {
      repoCache.clear();
      commitsTree.refresh();
      stashesTree.refresh();
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(refreshViews),
    vscode.commands.registerCommand("gitTm.open", (arg) => cmdOpen(arg, "")),
    vscode.commands.registerCommand("gitTm.openCompare", (arg) => cmdOpen(arg, "#/compare")),
    vscode.commands.registerCommand("gitTm.openReflog", (arg) => cmdOpen(arg, "#/reflog")),
    vscode.commands.registerCommand("gitTm.openInsights", (arg) => cmdOpen(arg, "#/insights")),
    vscode.commands.registerCommand("gitTm.openFileHistory", cmdOpenFileHistory),
    vscode.commands.registerCommand("gitTm.openLineHistory", cmdOpenLineHistory),
    vscode.commands.registerCommand("gitTm.openFunctionHistory", cmdOpenFunctionHistory),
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
