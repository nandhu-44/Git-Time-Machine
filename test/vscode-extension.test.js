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
const registered = { commands: new Map(), trees: new Map(), providers: new Map(), serializers: new Map() };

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
      showInformationMessage() {},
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
  const fake = fakeVscode(repo);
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
  for (const c of ["gitTm.open", "gitTm.openFileHistory", "gitTm.openCompare", "gitTm.openReflog", "gitTm.openInsights", "gitTm.openCommit", "gitTm.openSettings", "gitTm.refreshViews"]) {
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
