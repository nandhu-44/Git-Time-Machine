import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  renderWebviewHtml,
  fileHistoryQuery,
  isRequest,
  isOpenFileMessage,
  resolveRepoFile,
  isEditModeEnabled,
  parsePorcelainBlameLine,
  formatInlineBlame,
} = require("../vscode/webview-html.cjs");

const index = readFileSync(new URL("../src/public/index.html", import.meta.url), "utf8");
const opts = {
  cspSource: "https://file+.vscode-resource.vscode-cdn.net",
  nonce: "abcDEF123456ghiJKL789",
  assetBase: "https://file+.vscode-resource.vscode-cdn.net/ext/src/public/",
  bridgeSrc: "https://file+.vscode-resource.vscode-cdn.net/ext/webview-bridge.js",
  initialQuery: 'path:"docs/a b.md"',
  initialHash: "#/compare",
};

test("every root-relative asset URL points at the webview resource root", () => {
  const out = renderWebviewHtml(index, opts);
  assert.doesNotMatch(out, /\s(src|href)="\/(?!\/)/, "no /app.css-style URLs left");
  for (const asset of ["app.css", "js/theme.js", "js/main.js", "js/ui.js", "logo.svg"]) {
    assert.ok(out.includes(`"https://file+.vscode-resource.vscode-cdn.net/ext/src/public/${asset}"`), asset);
  }
  assert.ok(out.includes('href="#/"'), "in-page links are left alone");
});

test("the CSP allows only nonce'd and extension scripts, and nothing inline", () => {
  const out = renderWebviewHtml(index, opts);
  const csp = out.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1].replace(/&#39;/g, "'");
  const directive = (name) => csp.split("; ").find((d) => d.startsWith(name + " "));
  assert.equal(directive("default-src"), "default-src 'none'");
  assert.equal(directive("script-src"), `script-src 'nonce-${opts.nonce}' ${opts.cspSource}`);
  assert.doesNotMatch(directive("script-src"), /unsafe-inline|unsafe-eval/);
  assert.ok(csp.includes("base-uri 'none'") && csp.includes("form-action 'none'") && csp.includes("connect-src 'none'"));
  assert.match(directive("img-src"), /avatars\.githubusercontent\.com/);
});

test("every script carries the nonce, and the bridge loads before the app", () => {
  const out = renderWebviewHtml(index, opts);
  const scripts = [...out.matchAll(/<script\b[^>]*>/g)].map((m) => m[0]);
  assert.ok(scripts.length >= 3);
  for (const s of scripts) assert.ok(s.includes(`nonce="${opts.nonce}"`), s);
  assert.ok(out.indexOf("webview-bridge.js") < out.indexOf("js/theme.js"));
  assert.ok(out.indexOf("webview-bridge.js") < out.indexOf("js/main.js"));
  assert.ok(out.indexOf("Content-Security-Policy") < out.indexOf("<script"), "policy before any script");
  assert.ok(out.includes('content="path:&quot;docs/a b.md&quot;"'), "initial query is escaped into a meta tag");
  assert.ok(out.includes('name="git-tm-initial-hash" content="#/compare"'), "initial hash is embedded in a meta tag");
});

test("a weak or missing nonce is refused", () => {
  assert.throws(() => renderWebviewHtml(index, { ...opts, nonce: "x" }), /nonce/);
  assert.throws(() => renderWebviewHtml(index, { ...opts, nonce: `abc" onload="x${"a".repeat(20)}` }), /nonce/);
});

test("file history queries follow renames, use forward slashes and quote paths with spaces", () => {
  assert.equal(fileHistoryQuery("src\\app.js"), "file:src/app.js");
  assert.equal(fileHistoryQuery("docs/a b.md"), 'file:"docs/a b.md"');
});

test("only well-formed API requests from the page are accepted", () => {
  const ok = { type: "request", id: 1, method: "GET", path: "/api/history", query: "rev=main" };
  assert.equal(isRequest(ok), true);
  assert.equal(isRequest({ ...ok, method: "POST", body: { op: "reword" } }), true);
  for (const bad of [
    null,
    "request",
    { ...ok, type: "response" },
    { ...ok, id: "1" },
    { ...ok, method: "DELETE" },
    { ...ok, path: "/etc/passwd" },
    { ...ok, path: "/api/../x" },
    { ...ok, query: { rev: "main" } },
    { ...ok, body: [1] },
    { ...ok, body: null },
  ]) {
    assert.equal(isRequest(bad), false, JSON.stringify(bad));
  }
});

test("openFile messages and repo file resolution reject path traversal", () => {
  assert.equal(isOpenFileMessage({ type: "openFile", path: "src/index.js" }), true);
  assert.equal(isOpenFileMessage({ type: "openFile", path: "src/index.js", line: 12 }), true);
  for (const bad of [
    null,
    { type: "request", path: "src/index.js" },
    { type: "openFile", path: "" },
    { type: "openFile", path: "src/a\0b" },
    { type: "openFile", path: "src/index.js", line: 0 },
    { type: "openFile", path: "src/index.js", line: "12" },
  ]) {
    assert.equal(isOpenFileMessage(bad), false, JSON.stringify(bad));
  }
  assert.ok(resolveRepoFile("/tmp/repo", "src/index.js")?.endsWith("src/index.js") || resolveRepoFile("/tmp/repo", "src/index.js")?.endsWith("src\\index.js"));
  assert.equal(resolveRepoFile("/tmp/repo", "../secret.txt"), null);
  assert.equal(resolveRepoFile("/tmp/repo", "/etc/passwd"), null);
  assert.equal(resolveRepoFile("/tmp/repo", "."), null);
});

test("parsePorcelainBlameLine and formatInlineBlame handle committed and uncommitted lines", () => {
  const committed = [
    "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2 10 10 1",
    "author Ada Lovelace",
    "author-mail <ada@example.com>",
    "author-time 1700000000",
    "author-tz +0000",
    "summary Add time travel view",
    "filename src/index.js",
    "\texport const x = 1;",
  ].join("\n");
  const info = parsePorcelainBlameLine(committed);
  assert.deepEqual(info, {
    hash: "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2",
    author: "Ada Lovelace",
    time: 1700000000,
    summary: "Add time travel view",
    uncommitted: false,
  });
  assert.equal(formatInlineBlame(info, 1700000000 + 3 * 86400), "Ada Lovelace, 3d ago · Add time travel view");

  const uncommitted = [
    "0000000000000000000000000000000000000000 5 5 1",
    "author Not Committed Yet",
    "summary Version of src/index.js from working tree",
    "\tconst y = 2;",
  ].join("\n");
  const u = parsePorcelainBlameLine(uncommitted);
  assert.equal(u.uncommitted, true);
  assert.equal(formatInlineBlame(u), "You, uncommitted");
  assert.equal(parsePorcelainBlameLine("not blame output"), null);
});

test("edit mode honours user settings (merged with remote machine settings), never workspace settings", () => {
  assert.equal(isEditModeEnabled(undefined), false);
  assert.equal(isEditModeEnabled({}), false);
  assert.equal(isEditModeEnabled({ globalValue: true }), true);
  assert.equal(isEditModeEnabled({ globalValue: "true" }), false, "only a real boolean counts");
  assert.equal(isEditModeEnabled({ workspaceValue: true }), false);
  assert.equal(isEditModeEnabled({ workspaceLanguageValue: true, workspaceFolderLanguageValue: true }), false);
  assert.equal(isEditModeEnabled({ workspaceFolderValue: true }), false);
  assert.equal(isEditModeEnabled({ globalValue: false, workspaceValue: true, workspaceFolderValue: true }), false);
});
