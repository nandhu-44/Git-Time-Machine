// Loads vscode/extension.cjs against a small stand-in for the `vscode` module (VS Code itself only runs
// in CI, see vscode/e2e), activates it, and checks what it registers and what its views show.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import Module, { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
let dir;
let repo;
let other;
let ext;
let fake;
const registered = { commands: new Map(), trees: new Map(), providers: new Map(), serializers: new Map() };
const messages = []; // information messages shown
const created = []; // webview panels opened

/** A webview panel that records its page and the messages sent to it. */
function fakePanel() {
  const panel = {
    sent: [],
    receive: null,
    webview: {
      html: "",
      cspSource: "vscode-webview:",
      asWebviewUri: (u) => ({ toString: () => `vscode-webview://ext${u.fsPath}` }),
      onDidReceiveMessage: (fn) => ((panel.receive = fn), { dispose() {} }),
      postMessage: (m) => panel.sent.push(m),
    },
    onDidDispose: (fn) => ((panel.disposed = fn), { dispose() {} }),
    reveal() {},
    dispose() {
      panel.disposed?.();
    },
    /** The route the page opens with. */
    get initialHash() {
      const m = /<meta name="git-tm-initial-hash" content="([^"]*)"/.exec(panel.webview.html);
      return m && m[1].replaceAll("&amp;", "&");
    },
  };
  created.push(panel);
  return panel;
}

function fakeVscode(workspaceRoot) {
  class EventEmitter {
    constructor() {
      this.listeners = [];
      this.event = (fn) => {
        this.listeners.push(fn);
        return { dispose() {} };
      };
    }
    fire(v) {
      for (const fn of this.listeners) fn(v);
    }
    dispose() {}
  }
  const disposable = () => ({ dispose() {} });
  const Uri = {
    file: (p) => ({ scheme: "file", fsPath: p, path: p }),
    from: ({ scheme, path: p, query }) => ({ scheme, path: p, query, fsPath: p }),
  };
  return {
    EventEmitter,
    Uri,
    TreeItem: class {
      constructor(label, collapsibleState) {
        this.label = label;
        this.collapsibleState = collapsibleState;
      }
    },
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    ThemeIcon: class {
      constructor(id) {
        this.id = id;
      }
    },
    ThemeColor: class {},
    MarkdownString: class {
      constructor(value = "") {
        this.value = value;
      }
    },
    StatusBarAlignment: { Left: 1, Right: 2 },
    ViewColumn: { Active: -1 },
    SymbolKind: { File: 0, Module: 1, Class: 4, Method: 5, Property: 6, Constructor: 8, Enum: 9, Interface: 10, Function: 11, Variable: 12, Constant: 13, Struct: 22 },
    DecorationRangeBehavior: { ClosedOpen: 1 },
    ConfigurationTarget: { Global: 1, Workspace: 2 },
    window: {
      activeTextEditor: undefined,
      visibleTextEditors: [],
      terminals: [],
      tabGroups: { activeTabGroup: { activeTab: undefined } },
      createStatusBarItem: () => ({ show() {}, hide() {}, dispose() {} }),
      createTextEditorDecorationType: () => ({ dispose() {} }),
      registerTreeDataProvider: (id, provider) => (registered.trees.set(id, provider), disposable()),
      registerWebviewPanelSerializer: (id, s) => (registered.serializers.set(id, s), disposable()),
      onDidChangeActiveTextEditor: disposable,
      onDidChangeTextEditorSelection: disposable,
      createWebviewPanel: () => fakePanel(),
      showInformationMessage: (msg) => messages.push(msg),
      showWarningMessage() {},
      showErrorMessage() {},
    },
    workspace: {
      workspaceFolders: [{ uri: Uri.file(workspaceRoot), name: "repo" }],
      getConfiguration: () => ({ get: (k, d) => d, inspect: () => ({}) }),
      registerTextDocumentContentProvider: (scheme, p) => (registered.providers.set(scheme, p), disposable()),
      onDidSaveTextDocument: disposable,
      onDidChangeConfiguration: disposable,
      onDidChangeWorkspaceFolders: disposable,
    },
    commands: {
      registerCommand: (id, fn) => (registered.commands.set(id, fn), disposable()),
      executeCommand: async () => {},
    },
    extensions: { getExtension: () => undefined },
  };
}

before(async () => {
  dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), "git-tm-ext-")));
  const env = { ...process.env, GIT_CONFIG_GLOBAL: path.join(dir, ".none"), GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "Ada", GIT_AUTHOR_EMAIL: "ada@example.com", GIT_COMMITTER_NAME: "Ada", GIT_COMMITTER_EMAIL: "ada@example.com" };
  const init = (where, files, message) => {
    mkdirSync(where, { recursive: true });
    const g = (...a) => execFileSync("git", a, { cwd: where, env, stdio: "ignore" });
    g("init", "-q", "-b", "main");
    for (const [f, c] of Object.entries(files)) writeFileSync(path.join(where, f), c);
    g("add", "-A");
    g("commit", "-q", "-m", message);
    return g;
  };
  repo = path.join(dir, "repo");
  const g = init(repo, { "a.txt": "one\n" }, "First commit");
  writeFileSync(path.join(repo, "a.txt"), "one\ntwo\n");
  g("commit", "-q", "-am", "Second [commit](command:evil)");
  writeFileSync(path.join(repo, "a.txt"), "stashed\n");
  g("stash", "push", "-q", "-m", "an idea for later");
  other = path.join(dir, "other");
  init(other, { "secret.txt": "not yours\n" }, "Other");

  // Serve our stand-in whenever the extension asks for "vscode".
  fake = fakeVscode(repo);
  const load = Module._load;
  Module._load = function (request, ...rest) {
    return request === "vscode" ? fake : load.call(this, request, ...rest);
  };
  ext = require("../vscode/extension.cjs");
  Module._load = load;
  ext.activate({ subscriptions: [] });
});

after(() => {
  ext?.deactivate();
  rmSync(dir, { recursive: true, force: true });
});

test("activating registers the commands, views, diff provider and tab restore", () => {
  for (const c of ["gitTm.open", "gitTm.openFileHistory", "gitTm.openLineHistory", "gitTm.openFunctionHistory", "gitTm.openCompare", "gitTm.openReflog", "gitTm.openInsights", "gitTm.openCommit", "gitTm.openSettings", "gitTm.refreshViews"]) {
    assert.ok(registered.commands.has(c), c);
  }
  for (const v of ["gitTm.launcher", "gitTm.scmLauncher", "gitTm.commits", "gitTm.stashes"]) assert.ok(registered.trees.has(v), v);
  assert.ok(registered.providers.has("gittm"));
  assert.ok(registered.serializers.has("gitTm"));
});

test("the Explore views are empty trees, so VS Code shows their welcome buttons", async () => {
  assert.deepEqual(await registered.trees.get("gitTm.launcher").getChildren(), []);
  assert.deepEqual(await registered.trees.get("gitTm.scmLauncher").getChildren(), []);
});

test("Recent Commits lists the branch's commits, newest first, each opening that commit", async () => {
  const nodes = await registered.trees.get("gitTm.commits").getChildren();
  assert.deepEqual(nodes.map((n) => n.item.label), ["Second [commit](command:evil)", "First commit"]);
  const first = nodes[0].item;
  assert.match(first.description, /^main · Ada, /);
  assert.equal(first.command.command, "gitTm.openCommit");
  assert.equal(first.command.arguments[0].root, repo);
  assert.match(first.command.arguments[0].hash, /^[0-9a-f]{40}$/);
  assert.match(first.tooltip.value, /\\\[commit\\\]\\\(command:evil\\\)/, "the subject is escaped in the tooltip");
  assert.equal(first.iconPath.id, "git-commit");
});

test("Stashes lists stashes with their ref and branch", async () => {
  const nodes = await registered.trees.get("gitTm.stashes").getChildren();
  assert.equal(nodes.length, 1);
  assert.equal(nodes[0].item.label, "an idea for later");
  assert.match(nodes[0].item.description, /^stash@\{0\} · main · /);
  assert.equal(nodes[0].item.command.command, "gitTm.openCommit");
});

test("the diff provider reads the workspace's repository and refuses others", async () => {
  const provider = registered.providers.get("gittm");
  const uri = (root, rev, file) => ({ scheme: "gittm", path: `/${file}`, query: JSON.stringify({ root, rev }) });
  assert.equal(await provider.provideTextDocumentContent(uri(repo, "HEAD~1", "a.txt")), "one\n");
  assert.equal(await provider.provideTextDocumentContent(uri(repo, "HEAD", "a.txt")), "one\ntwo\n");
  assert.equal(await provider.provideTextDocumentContent(uri(repo, "", "a.txt")), "", "empty side");
  const refused = await provider.provideTextDocumentContent(uri(other, "HEAD", "secret.txt"));
  assert.match(refused, /Open this diff from Git Time Machine/);
  assert.doesNotMatch(refused, /not yours/);
  assert.equal(await provider.provideTextDocumentContent({ scheme: "gittm", path: "/a.txt", query: "not json" }), "");
});

test("a restored tab for a repository that's gone is closed instead of left broken", async () => {
  let disposed = false;
  await registered.serializers.get("gitTm").deserializeWebviewPanel({ dispose: () => (disposed = true), webview: {} }, { root: path.join(dir, "missing"), hash: "#/" });
  assert.equal(disposed, true);
});

test("Open Line History finds the editor's lines in the last commit and opens their history", async () => {
  const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
  const run = registered.commands.get("gitTm.openLineHistory");
  const at = (l1, c1, l2 = l1, c2 = c1) => ({ start: { line: l1, character: c1 }, end: { line: l2, character: c2 } });
  const edit = (file, text, selection) =>
    (fake.window.activeTextEditor = {
      document: { uri: fake.Uri.file(path.join(repo, file)), lineCount: text.split("\n").length, getText: () => text },
      selection,
    });
  try {
    // The last commit has "one\ntwo\n". A line added above "two" makes it line 3 in the editor.
    const opened = created.length;
    edit("a.txt", "zero\none\ntwo\n", at(2, 0, 2, 3));
    await run(fake.window.activeTextEditor.document.uri);
    assert.equal(created.length, opened + 1, "a panel opened");
    const panel = created.at(-1);
    assert.equal(panel.initialHash, `#/lines/${head}/a.txt?lines=2&local=3`);

    // With the panel open, it moves to the next lines (once its page is ready). Selecting lines 2-3 as
    // whole lines ends the selection at the start of line 4, which isn't part of it.
    edit("a.txt", "zero\none\ntwo\n", at(1, 0, 3, 0));
    await run();
    panel.receive({ type: "ready" });
    assert.deepEqual(panel.sent.at(-1), { type: "navigate", hash: `#/lines/${head}/a.txt?lines=1-2&local=2-3` });

    // From the inline blame hover: one line, given with the file.
    edit("a.txt", "one\ntwo\n", at(0, 0));
    await run(fake.window.activeTextEditor.document.uri, 2);
    assert.deepEqual(panel.sent.at(-1), { type: "navigate", hash: `#/lines/${head}/a.txt?lines=2` }, "no local lines when nothing moved");
    assert.equal(created.length, opened + 1, "the same panel");

    edit("a.txt", "one\nnew\ntwo\n", at(1, 0, 1, 3));
    await run();
    assert.equal(messages.at(-1), "Git Time Machine: This line isn't committed yet, so it has no history.");
    edit("new.txt", "fresh\n", at(0, 0));
    await run();
    assert.equal(messages.at(-1), "Git Time Machine: new.txt isn't in the last commit yet, so its lines have no history.");
    fake.window.activeTextEditor = undefined;
    await run();
    assert.equal(messages.at(-1), "Git Time Machine: select some lines in a file to see their history.");
    assert.equal(created.length, opened + 1, "none of those opened anything");
  } finally {
    fake.window.activeTextEditor = undefined;
  }
});

test("Open Function History follows the whole function around the cursor", async () => {
  // A repository of its own, so the commits the other tests list stay as they are.
  const fdir = path.join(dir, "funcs");
  mkdirSync(fdir);
  const env = { ...process.env, GIT_CONFIG_GLOBAL: path.join(dir, ".none"), GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "Ada", GIT_AUTHOR_EMAIL: "ada@example.com", GIT_COMMITTER_NAME: "Ada", GIT_COMMITTER_EMAIL: "ada@example.com" };
  const g = (...a) => execFileSync("git", a, { cwd: fdir, env, encoding: "utf8" }).trim();
  const code = ["// helpers", "export function outer(a) {", "  const inner = (b) => {", "    return b * 2;", "  };", "  return inner(a);", "}", ""].join("\n");
  writeFileSync(path.join(fdir, "f.js"), code);
  g("init", "-q", "-b", "main");
  g("add", "-A");
  g("commit", "-q", "-m", "Add helpers");
  const head = g("rev-parse", "HEAD");
  const run = registered.commands.get("gitTm.openFunctionHistory");
  const at = (line) => ({ start: { line, character: 2 }, end: { line, character: 2 } });
  const edit = (text, selection) =>
    (fake.window.activeTextEditor = {
      document: { uri: fake.Uri.file(path.join(fdir, "f.js")), lineCount: text.split("\n").length, getText: () => text, lineAt: (n) => ({ text: text.split("\n")[n] }) },
      selection,
    });
  const exec = fake.commands.executeCommand;
  try {
    // Without symbols (a language with no symbol provider): the heuristic finds the innermost function.
    const opened = created.length;
    edit(code, at(3));
    await run();
    assert.equal(created.length, opened + 1);
    const panel = created.at(-1);
    assert.equal(panel.initialHash, `#/lines/${head}/f.js?lines=3-5&fn=inner()`);

    // With symbols (named so only they could give those names). TypeScript reports `const inner = () =>`
    // as a variable holding a function; the innermost symbol around the cursor wins. Two lines are added
    // above, uncommitted: the function is found in the editor, then in the commit.
    const range = (a, b) => ({ start: { line: a, character: 0 }, end: { line: b, character: 1 } });
    fake.commands.executeCommand = async (id) =>
      id === "vscode.executeDocumentSymbolProvider"
        ? [{ name: "outerSym", kind: fake.SymbolKind.Function, range: range(3, 8), children: [{ name: "innerSym", kind: fake.SymbolKind.Constant, range: range(4, 6), children: [] }] }]
        : undefined;
    edit(`// a\n// b\n${code}`, at(5));
    await run();
    panel.receive({ type: "ready" });
    assert.deepEqual(panel.sent.at(-1), { type: "navigate", hash: `#/lines/${head}/f.js?lines=3-5&local=5-7&fn=innerSym()` });
    edit(`// a\n// b\n${code}`, at(7));
    await run();
    assert.deepEqual(panel.sent.at(-1), { type: "navigate", hash: `#/lines/${head}/f.js?lines=2-7&local=4-9&fn=outerSym()` }, "outside the inner one");

    fake.commands.executeCommand = exec;
    edit(code, at(0));
    await run();
    assert.match(messages.at(-1), /there's no function around the cursor/);
  } finally {
    fake.commands.executeCommand = exec;
    fake.window.activeTextEditor = undefined;
  }
});
