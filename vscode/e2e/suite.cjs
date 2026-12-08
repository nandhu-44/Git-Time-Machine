"use strict";
// Extension tests that run inside VS Code (see run.mjs). No test framework: each test throws on failure.

const assert = require("node:assert/strict");
const path = require("node:path");
const vscode = require("vscode");

const repo = process.env.GIT_TM_E2E_REPO;
const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(check, what, ms = 15000) {
  const start = Date.now();
  while (Date.now() - start < ms) {
    if (await check()) return;
    await wait(100);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

const gitTmTabs = () =>
  vscode.window.tabGroups.all.flatMap((g) => g.tabs).filter((t) => t.input instanceof vscode.TabInputWebview && /gitTm/.test(t.input.viewType));
const gittm = (rev, file) => vscode.Uri.from({ scheme: "gittm", path: `/${file}`, query: JSON.stringify({ root: repo, rev }) });

test("activates and registers its commands", async () => {
  const ext = vscode.extensions.getExtension("nandhu-44.git-tm");
  assert.ok(ext, "the extension is installed");
  await ext.activate();
  assert.ok(ext.isActive);
  const commands = await vscode.commands.getCommands(true);
  for (const c of ["gitTm.open", "gitTm.openFileHistory", "gitTm.openLineHistory", "gitTm.openFunctionHistory", "gitTm.openCompare", "gitTm.openReflog", "gitTm.openInsights", "gitTm.openCommit", "gitTm.openSettings"]) {
    assert.ok(commands.includes(c), `${c} is registered`);
  }
});

test("opens one Git Time Machine tab per repository", async () => {
  await vscode.commands.executeCommand("gitTm.open");
  await until(() => gitTmTabs().length === 1, "the Git Time Machine tab");
  await vscode.commands.executeCommand("gitTm.open");
  await wait(500);
  assert.equal(gitTmTabs().length, 1, "the open tab is reused");
  assert.match(gitTmTabs()[0].label, /Time Machine: repo/);
});

test("File History works from an editor, and again while the panel has focus", async () => {
  const doc = await vscode.workspace.openTextDocument(path.join(repo, "a.txt"));
  await vscode.window.showTextDocument(doc);
  await vscode.commands.executeCommand("gitTm.openFileHistory");
  await until(() => gitTmTabs().some((t) => t.isActive), "the panel to come to the front");
  await vscode.commands.executeCommand("gitTm.openFileHistory"); // remembers the last file editor
  await wait(300);
  assert.equal(gitTmTabs().length, 1);
});

test("Line History opens from the lines selected in an editor", async () => {
  const doc = await vscode.workspace.openTextDocument(path.join(repo, "a.txt"));
  const editor = await vscode.window.showTextDocument(doc);
  editor.selection = new vscode.Selection(1, 0, 1, 3); // "two"
  await vscode.commands.executeCommand("gitTm.openLineHistory");
  await until(() => gitTmTabs().some((t) => t.isActive), "the panel to come to the front");
  assert.equal(gitTmTabs().length, 1, "the open tab is reused");
});

test("serves files at a revision for VS Code's diff editor", async () => {
  const before = await vscode.workspace.openTextDocument(gittm("HEAD~1", "a.txt"));
  assert.equal(before.getText(), "one\n");
  const after = await vscode.workspace.openTextDocument(gittm("HEAD", "a.txt"));
  assert.equal(after.getText(), "one\ntwo\n");
  // The diff command itself opens without error.
  await vscode.commands.executeCommand("vscode.diff", gittm("HEAD~1", "a.txt"), gittm("HEAD", "a.txt"), "a.txt (e2e)");
});

test("won't read repositories outside the workspace", async () => {
  const outside = vscode.Uri.from({ scheme: "gittm", path: "/secret.txt", query: JSON.stringify({ root: process.env.GIT_TM_E2E_OTHER, rev: "HEAD" }) });
  const doc = await vscode.workspace.openTextDocument(outside);
  assert.match(doc.getText(), /Open this diff from Git Time Machine/);
  assert.doesNotMatch(doc.getText(), /not yours/);
});

test("edit mode isn't turned on by workspace settings", async () => {
  const config = vscode.workspace.getConfiguration("gitTm");
  try {
    await config.update("enableEditMode", true, vscode.ConfigurationTarget.Workspace);
  } catch {
    // VS Code refuses to write a machine-scoped setting into the workspace: that is the point.
  }
  const inspected = vscode.workspace.getConfiguration("gitTm").inspect("enableEditMode");
  assert.notEqual(inspected.globalValue, true);
});

module.exports.run = async () => {
  let failed = 0;
  for (const t of tests) {
    try {
      await t.fn();
      console.log(`ok - ${t.name}`);
    } catch (err) {
      failed++;
      console.error(`not ok - ${t.name}\n${err?.stack || err}`);
    }
  }
  console.log(`${tests.length - failed}/${tests.length} extension tests passed`);
  if (failed) throw new Error(`${failed} of ${tests.length} extension tests failed`);
};
