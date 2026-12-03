import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { api, avatar } from "../src/public/js/ui.js";

afterEach(() => {
  delete globalThis.gitTmBridge;
});

test("api() talks to the VS Code bridge instead of fetch when one is present", async () => {
  const sent = [];
  globalThis.gitTmBridge = {
    request: async (msg) => {
      sent.push(msg);
      return { status: 200, data: { ok: true, avatars: { "ada@example.com": "https://avatars.githubusercontent.com/u/1?s=64&v=4" } } };
    },
  };
  const data = await api("history", { rev: "main", follow: true, skip: 0, author: "", path: undefined });
  assert.deepEqual(data.ok, true);
  assert.deepEqual(sent, [{ method: "GET", path: "/api/history", query: "rev=main&follow=1&skip=0", body: undefined }]);
  assert.match(String(avatar("Ada", "ada@example.com")), /avatars\.githubusercontent\.com/, "avatar map is filled like over HTTP");

  await api("edit/preview", {}, { method: "POST", body: { op: "reword" } });
  assert.deepEqual(sent[1], { method: "POST", path: "/api/edit/preview", query: "", body: { op: "reword" } });
});

test("bridge errors become thrown errors with status and conflicts", async () => {
  globalThis.gitTmBridge = { request: async () => ({ status: 409, data: { error: "Conflict in a.txt", conflicts: ["a.txt"] } }) };
  await assert.rejects(api("edit/apply", {}, { method: "POST", body: {} }), (err) => {
    assert.equal(err.message, "Conflict in a.txt");
    assert.equal(err.status, 409);
    assert.deepEqual(err.conflicts, ["a.txt"]);
    return true;
  });
  globalThis.gitTmBridge = { request: async () => undefined };
  await assert.rejects(api("repo"), { message: "Request failed (500)" });
});

test("clearAvatars() forgets avatar URLs, for when avatars are turned off", async () => {
  const { clearAvatars } = await import("../src/public/js/ui.js");
  globalThis.gitTmBridge = { request: async () => ({ status: 200, data: { avatars: { "b@example.com": "https://www.gravatar.com/avatar/x" } } }) };
  await api("repo");
  assert.match(String(avatar("B", "b@example.com")), /gravatar/);
  clearAvatars();
  assert.doesNotMatch(String(avatar("B", "b@example.com")), /<img/);
});

test("apply and undo requests are tracked, so change polling can ignore them", async () => {
  const { historyWriteState } = await import("../src/public/js/ui.js");
  let release;
  globalThis.gitTmBridge = {
    request: (msg) =>
      msg.path === "/api/state" ? Promise.resolve({ status: 200, data: { fingerprint: "after-edit" } }) : new Promise((r) => (release = () => r({ status: 200, data: {} }))),
  };
  const start = historyWriteState();
  assert.equal(start.busy, false);
  const pending = api("edit/apply", {}, { method: "POST", body: {} });
  assert.equal(historyWriteState().busy, true);
  release();
  await pending;
  const end = historyWriteState();
  assert.equal(end.busy, false);
  assert.notEqual(end.seq, start.seq, "a poll that overlapped the apply can tell");
  assert.equal(end.fingerprint, "after-edit", "the state right after the write is remembered as git-tm's own");

  globalThis.gitTmBridge = { request: async () => ({ status: 200, data: {} }) };
  await api("history");
  assert.equal(historyWriteState().seq, end.seq, "reads don't count");
});

test("shownEmail hides the server's placeholder tokens", async () => {
  const { shownEmail } = await import("../src/public/js/ui.js");
  assert.equal(shownEmail("ada@example.com"), "ada@example.com");
  assert.equal(shownEmail("hidden:0123456789ab"), "");
  assert.equal(shownEmail(""), "");
  assert.equal(shownEmail(undefined), "");
});
