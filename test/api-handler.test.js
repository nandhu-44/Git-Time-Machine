import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { openRepo } from "../src/git.js";
import { createApiHandler } from "../src/server.js";
import { makeFixture } from "./fixture.js";

let fx;
let repo;

before(async () => {
  fx = makeFixture();
  // Edits write commits, so the repository needs an identity even on CI machines without a global one.
  fx.git("config", "user.name", "Ada Lovelace");
  fx.git("config", "user.email", "ada@example.com");
  repo = await openRepo(fx.repo);
});

after(() => rmSync(fx.dir, { recursive: true, force: true }));

test("handles GET routes without any HTTP server", async () => {
  const api = createApiHandler(repo, { avatars: false });
  const info = await api.handle({ path: "/api/repo" });
  assert.equal(info.status, 200);
  assert.equal(info.data.edit, false);
  assert.equal(info.data.avatars, false);

  // Query as URLSearchParams, a string or a plain object.
  for (const query of [new URLSearchParams({ limit: "2" }), "limit=2", { limit: "2" }]) {
    const res = await api.handle({ path: "/api/history", query });
    assert.equal(res.status, 200);
    assert.equal(res.data.commits.length, 2);
  }
});

test("errors come back as statuses, never as rejections", async () => {
  const api = createApiHandler(repo);
  assert.deepEqual(await api.handle({ path: "/api/nope" }), { status: 404, data: { error: "Unknown endpoint" } });
  assert.equal((await api.handle({ path: "/api/commit" })).status, 400, "missing parameter");
  assert.equal((await api.handle({ path: "/api/commit", query: { rev: "does-not-exist" } })).status, 404);
  assert.equal(api.has("GET", "/api/history"), true);
  assert.equal(api.has("DELETE", "/api/history"), false);
  assert.equal(api.has("GET", "constructor"), false, "only real routes count");
});

test("edit routes are refused unless edit mode is on, with a custom message", async () => {
  const api = createApiHandler(repo, { editOffMessage: "Turn on gitTm.enableEditMode to change history." });
  const res = await api.handle({ method: "POST", path: "/api/edit/preview", body: { op: "reword", commit: "HEAD", message: "x" } });
  assert.equal(res.status, 403);
  assert.match(res.data.error, /gitTm\.enableEditMode/);
});

test("bodies must be objects, and are read only by routes that need them", async () => {
  const api = createApiHandler(repo, { edit: true });
  assert.equal((await api.handle({ method: "POST", path: "/api/edit/preview", body: ["not", "an", "object"] })).status, 400);
  let read = 0;
  const lazy = async () => {
    read++;
    return {};
  };
  await api.handle({ path: "/api/repo", body: lazy });
  assert.equal(read, 0);
});

test("preview, then apply with the one-time token, then undo", async () => {
  const events = [];
  const api = createApiHandler(repo, { edit: true, onEdit: (e) => events.push(e.op) });
  const before = fx.git("rev-parse", "main");
  const preview = await api.handle({ method: "POST", path: "/api/edit/preview", body: { op: "reword", commit: "main", message: "Reworded by the handler" } });
  assert.equal(preview.status, 200, JSON.stringify(preview.data));
  const applied = await api.handle({ method: "POST", path: "/api/edit/apply", body: { token: preview.data.token } });
  assert.equal(applied.status, 200, JSON.stringify(applied.data));
  assert.equal(fx.git("log", "-1", "--format=%s", "main"), "Reworded by the handler");
  assert.equal((await api.handle({ method: "POST", path: "/api/edit/apply", body: { token: preview.data.token } })).status, 400, "single use");
  const undo = await api.handle({ method: "POST", path: "/api/edit/undo", body: { id: applied.data.id } });
  assert.equal(undo.status, 200);
  assert.equal(fx.git("rev-parse", "main"), before);
  assert.deepEqual(events, ["reword", "undo"]);
});

test("onLog is called once per request, and not for state polling", async () => {
  const log = [];
  const api = createApiHandler(repo, { onLog: (e) => log.push(`${e.status} ${e.path}`) });
  await api.handle({ path: "/api/state" });
  await api.handle({ path: "/api/repo" });
  await api.handle({ path: "/api/commit", query: { rev: "nope" } });
  assert.deepEqual(log, ["200 /api/repo", "404 /api/commit"]);
});

test("emails: false replaces every author and committer email, and keeps avatars matched", async () => {
  const shown = createApiHandler(repo, { avatars: true });
  const hidden = createApiHandler(repo, { avatars: true, emails: false });
  assert.equal((await hidden.handle({ path: "/api/repo" })).data.emails, false);
  assert.equal((await shown.handle({ path: "/api/repo" })).data.emails, true);
  for (const [path, query] of [
    ["/api/history", { limit: "20" }],
    ["/api/commit", { rev: "HEAD" }],
    ["/api/reflog", {}],
    ["/api/insights", {}],
    ["/api/blame", { rev: "HEAD", path: "src/greeting.txt" }],
    ["/api/range", { from: "HEAD~2", to: "HEAD" }],
  ]) {
    const a = await shown.handle({ path, query });
    const b = await hidden.handle({ path, query });
    assert.equal(b.status, 200, `${path}: ${JSON.stringify(b.data).slice(0, 120)}`);
    assert.equal(a.status, 200, path);
    const text = JSON.stringify(b.data);
    assert.doesNotMatch(text, /ada@example\.com/i, `${path} leaks an email`);
    if (/ada@example\.com/.test(JSON.stringify(a.data))) assert.match(text, /hidden:[0-9a-f]{12}/, path);
    // Avatar keys use the same tokens as the commits, so pictures still line up.
    for (const key of Object.keys(b.data.avatars || {})) assert.match(key, /^hidden:[0-9a-f]{12}$/, path);
  }
  const c1 = (await hidden.handle({ path: "/api/commit", query: { rev: "HEAD" } })).data.commit;
  const c2 = (await hidden.handle({ path: "/api/commit", query: { rev: "HEAD" } })).data.commit;
  assert.equal(c1.email, c2.email, "tokens are stable");
});

test("with emails hidden, a date-only edit keeps the real author email", async () => {
  const api = createApiHandler(repo, { edit: true, emails: false });
  const before = fx.git("log", "-1", "--format=%an <%ae>", "main");
  const preview = await api.handle({ method: "POST", path: "/api/edit/preview", body: { op: "author", commit: "main", author: { date: 1600000000 } } });
  assert.equal(preview.status, 200, JSON.stringify(preview.data));
  const applied = await api.handle({ method: "POST", path: "/api/edit/apply", body: { token: preview.data.token } });
  assert.equal(applied.status, 200, JSON.stringify(applied.data));
  assert.equal(fx.git("log", "-1", "--format=%an <%ae>", "main"), before, "name and email unchanged");
  assert.equal(fx.git("log", "-1", "--format=%at", "main"), "1600000000");
  await api.handle({ method: "POST", path: "/api/edit/undo", body: { id: applied.data.id } });
});
