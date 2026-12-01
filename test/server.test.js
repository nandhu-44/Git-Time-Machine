import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { rmSync } from "node:fs";
import { openRepo } from "../src/git.js";
import { createServer, listen } from "../src/server.js";
import { makeFixture } from "./fixture.js";

let fx;
let server;
let port;

before(async () => {
  fx = makeFixture();
  server = createServer(await openRepo(fx.repo), { avatars: true });
  port = await listen(server, 0, "127.0.0.1");
});

after(() => {
  server.close();
  rmSync(fx.dir, { recursive: true, force: true });
});

function request(path, { method = "GET", headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path, method, headers: { host: `localhost:${port}`, ...headers } }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
    });
    req.on("error", reject);
    req.end();
  });
}

test("serves the UI with a strict content security policy", async () => {
  const res = await request("/");
  assert.equal(res.status, 200);
  assert.match(res.headers["content-type"], /text\/html/);
  assert.match(res.headers["content-security-policy"], /script-src 'self'/);
  assert.match(res.body, /Git Time Machine/);
});

test("API returns JSON", async () => {
  const res = await request("/api/history?limit=2");
  assert.equal(res.status, 200);
  const data = JSON.parse(res.body);
  assert.equal(data.commits.length, 2);
  assert.ok(data.avatars["1234+grace@users.noreply.github.com"].startsWith("https://avatars.githubusercontent.com/u/1234"));
});

test("GET /api/reflog returns reflog entries and avatars", async () => {
  const res = await request("/api/reflog?limit=3");
  assert.equal(res.status, 200);
  const data = JSON.parse(res.body);
  assert.equal(data.entries.length, 3);
  assert.equal(data.entries[0].selector, "HEAD@{0}");
  assert.equal(typeof data.entries[0].orphaned, "boolean");
});

test("history for a branch avoids URLs that ad blockers filter", async () => {
  // EasyPrivacy (used by uBlock Origin and others) blocks any URL containing "/log?ref=".
  const res = await request("/api/history?rev=main&limit=1");
  assert.equal(res.status, 200);
  assert.equal(JSON.parse(res.body).commits.length, 1);
  const ui = await request("/js/history.js");
  assert.doesNotMatch(ui.body, /api\("log"/);
});

test("unknown revisions are 404, bad ones 400", async () => {
  assert.equal((await request("/api/commit?rev=nope")).status, 404);
  assert.equal((await request("/api/commit?rev=--output%3D%2Ftmp%2Fx")).status, 400);
  assert.equal((await request("/api/commit")).status, 400);
});

test("rejects foreign Host headers (DNS rebinding)", async () => {
  const res = await request("/api/repo", { headers: { host: "evil.example:80" } });
  assert.equal(res.status, 421);
});

test("host names are matched case-insensitively", async () => {
  const res = await request("/api/repo", { headers: { host: `LOCALHOST:${port}` } });
  assert.equal(res.status, 200);
});

test("malformed URLs are a bad request, not a server error", async () => {
  const res = await request("/%E0%A4%A");
  assert.equal(res.status, 400);
});

test("edit routes are off unless the server is started in edit mode", async () => {
  const repo = JSON.parse((await request("/api/repo")).body);
  assert.equal(repo.edit, false);
  assert.equal((await request("/api/edit/backups")).status, 403);
  const res = await request("/api/edit/preview", { method: "POST", headers: { "x-git-tm": "1", "content-type": "application/json" } });
  assert.equal(res.status, 403);
  assert.match(JSON.parse(res.body).error, /--edit/);
});

test("edit mode refuses non-loopback hosts", () => {
  assert.throws(() => createServer({}, { host: "0.0.0.0", edit: true }), /loopback/);
});

test("POST endpoints require the custom header", async () => {
  const res = await request("/api/fetch", { method: "POST" });
  assert.equal(res.status, 403);
});

test("static files cannot escape the public directory", async () => {
  for (const p of ["/../package.json", "/%2e%2e/package.json", "/..%2fgit.js"]) {
    const res = await request(p);
    assert.ok([403, 404].includes(res.status), `${p} -> ${res.status}`);
  }
});

test("listen moves to the next free port", async () => {
  const other = createServer(await openRepo(fx.repo));
  const p = await listen(other, port, "127.0.0.1");
  assert.ok(p > port);
  other.close();
});

test("a throwing onLog never fails the request or logs it twice", async () => {
  const calls = [];
  const s = createServer(await openRepo(fx.repo), {
    avatars: false,
    onLog: (e) => {
      calls.push(e.status);
      throw new Error("logger broke");
    },
  });
  const p = await listen(s, 0, "127.0.0.1");
  const errors = [];
  const orig = console.error;
  console.error = (m) => errors.push(String(m));
  try {
    const res = await new Promise((resolve, reject) => {
      http.get({ host: "127.0.0.1", port: p, path: "/api/repo", headers: { host: `localhost:${p}` } }, (r) => {
        r.resume();
        r.on("end", () => resolve(r.statusCode));
      }).on("error", reject);
    });
    assert.equal(res, 200);
    assert.deepEqual(calls, [200], "logged once, as a success");
    assert.match(errors.join("\n"), /onLog failed: Error: logger broke/);
  } finally {
    console.error = orig;
    s.close();
  }
});
