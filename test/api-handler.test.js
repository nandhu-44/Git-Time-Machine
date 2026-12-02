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
