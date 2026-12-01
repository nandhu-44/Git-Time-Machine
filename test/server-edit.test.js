import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { openRepo } from "../src/git.js";
import { createServer, listen } from "../src/server.js";

let dir;
let root;
let server;
let port;
const events = [];
const git = (...args) => execFileSync("git", args, { cwd: root, env: { ...process.env, GIT_CONFIG_GLOBAL: path.join(dir, ".no-global"), GIT_CONFIG_NOSYSTEM: "1" } }).toString().trim();

before(async () => {
  dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), "git-tm-server-edit-")));
  root = path.join(dir, "repo");
  mkdirSync(root);
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Ada Lovelace");
  git("config", "user.email", "ada@example.com");
  git("config", "commit.gpgsign", "false");
  for (const [i, name] of ["A", "B", "C"].entries()) {
    writeFileSync(path.join(root, `${name}.txt`), `${name}\n`);
    git("add", "-A");
    execFileSync("git", ["commit", "-q", "-m", `${name}: add file`], {
      cwd: root,
      env: { ...process.env, GIT_CONFIG_GLOBAL: path.join(dir, ".no-global"), GIT_AUTHOR_DATE: `@${1700000000 + i * 60} +0000`, GIT_COMMITTER_DATE: `@${1700000000 + i * 60} +0000` },
    });
  }
  server = createServer(await openRepo(root), { edit: true, avatars: false, onEdit: (e) => events.push(e) });
  port = await listen(server, 0, "127.0.0.1");
});

after(() => {
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

function request(p, { method = "GET", headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: p, method, headers: { host: `localhost:${port}`, ...headers } }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString();
        let data;
        try {
          data = JSON.parse(text);
        } catch {
          data = text;
        }
        resolve({ status: res.statusCode, data });
      });
    });
    req.on("error", reject);
    req.end(body);
  });
}

const post = (p, obj, extra = {}) =>
  request(p, { method: "POST", headers: { "x-git-tm": "1", "content-type": "application/json", ...extra }, body: JSON.stringify(obj) });

test("the repo reports edit mode", async () => {
  assert.equal((await request("/api/repo")).data.edit, true);
});

test("edit requests need the custom header, a JSON body and a sane size", async () => {
  assert.equal((await request("/api/edit/preview", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status, 403);
  assert.equal((await request("/api/edit/preview", { method: "POST", headers: { "x-git-tm": "1", "content-type": "text/plain" }, body: "{}" })).status, 415);
  assert.equal((await request("/api/edit/preview", { method: "POST", headers: { "x-git-tm": "1", "content-type": "application/json" }, body: "not json" })).status, 400);
  assert.equal((await post("/api/edit/preview", { op: "reword", commit: "HEAD", message: "x".repeat(70 * 1024) })).status, 413);
});

test("preview, apply with a one-time token, list and undo", async () => {
  const before = git("rev-parse", "main");
  const preview = await post("/api/edit/preview", { op: "reword", commit: "HEAD~1", message: "B: renamed" });
  assert.equal(preview.status, 200);
  assert.match(preview.data.token, /^[0-9a-f]{32}$/);
  assert.equal(preview.data.plan.rewritten.length, 2);
  assert.equal(git("rev-parse", "main"), before, "preview changes nothing");

  assert.equal((await post("/api/edit/apply", { token: "0".repeat(32) })).status, 400);
  const applied = await post("/api/edit/apply", { token: preview.data.token });
  assert.equal(applied.status, 200);
  assert.equal(git("log", "-1", "--format=%s", "main~1"), "B: renamed");
  assert.equal(events.at(-1).op, "reword");

  const again = await post("/api/edit/apply", { token: preview.data.token });
  assert.equal(again.status, 400, "a token can only be used once");

  const list = await request("/api/edit/backups");
  assert.equal(list.data.backups[0].id, applied.data.id);

  const undo = await post("/api/edit/undo", { id: applied.data.id });
  assert.equal(undo.status, 200);
  assert.equal(git("rev-parse", "main"), before);
  assert.equal(events.at(-1).op, "undo");
});

test("errors come back as JSON with a useful status", async () => {
  const bad = await post("/api/edit/preview", { op: "explode", commit: "HEAD" });
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /Unknown edit/);
  const badUndo = await post("/api/edit/undo", { id: "nope" });
  assert.equal(badUndo.status, 400);
});

test("the same preview applied twice at once moves the branch only once", async () => {
  const before = git("rev-parse", "main");
  const backupsBefore = git("for-each-ref", "--format=%(refname)", "refs/git-tm/backups/").split("\n").filter(Boolean).length;
  const preview = await post("/api/edit/preview", { op: "reword", commit: "HEAD", message: "C: renamed once" });
  const [a, b] = await Promise.all([post("/api/edit/apply", { token: preview.data.token }), post("/api/edit/apply", { token: preview.data.token })]);
  const statuses = [a.status, b.status].sort();
  assert.equal(statuses[0], 200);
  assert.ok([400, 409].includes(statuses[1]), `second apply got ${statuses[1]}`);
  // Overlapping requests must be stopped by the busy guard, before any backup work starts,
  // rather than later by the branch compare-and-swap ("changed since this edit was previewed").
  const second = a.status === 200 ? b : a;
  if (second.status === 409) assert.match(second.data.error, /already being applied/);
  assert.notEqual(git("rev-parse", "main"), before);
  assert.equal(git("rev-parse", "main~1"), git("rev-parse", `${before}~1`), "only one commit was replaced");
  const backupsAfter = git("for-each-ref", "--format=%(refname)", "refs/git-tm/backups/").split("\n").filter(Boolean).length;
  assert.equal(backupsAfter, backupsBefore + 1, "exactly one backup");
});
