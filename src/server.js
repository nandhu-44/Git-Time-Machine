// Local HTTP server: JSON API over the repository + the static UI.
// Uses only node:http. Bound to loopback by default and checks the Host
// header so other websites cannot read the repository via DNS rebinding.

import http from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GitError } from "./git.js";
import { planEdit, applyEdit, listBackups, undoEdit } from "./edit.js";

const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "public");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json; charset=utf-8",
};

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https://avatars.githubusercontent.com https://www.gravatar.com",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
const MAX_BODY = 64 * 1024;
const PLAN_TTL = 10 * 60 * 1000;

function md5(s) {
  return createHash("md5").update(s).digest("hex");
}

/** Avatar URL for an email: GitHub noreply addresses map exactly, otherwise Gravatar. */
function avatarUrl(email) {
  if (!email) return null;
  const e = email.trim().toLowerCase();
  const gh = e.match(/^(?:(\d+)\+)?([^@]+)@users\.noreply\.github\.com$/);
  if (gh && gh[1]) return `https://avatars.githubusercontent.com/u/${gh[1]}?s=64&v=4`;
  return `https://www.gravatar.com/avatar/${md5(e)}?s=64&d=blank`;
}

function attachAvatars(enabled, ...lists) {
  if (!enabled) return {};
  const map = {};
  for (const list of lists) {
    for (const item of list || []) {
      for (const email of [item.email, item.committerEmail]) {
        if (email && !(email in map)) map[email] = avatarUrl(email);
      }
    }
  }
  return map;
}

/**
 * The JSON API without a transport: the HTTP server and the VS Code extension both use it, so
 * routes, validation and edit tokens live in one place.
 * handle({ method, path, query, body }) resolves to { status, data } and never throws.
 * `body` is a parsed object, or a function returning a promise of one (read only by routes that need it).
 */
export function createApiHandler(repo, { avatars = true, emails = true, edit = false, onEdit, onLog, editOffMessage } = {}) {
  // Previewed plans, by one-time token, so apply can only move a branch to a tip git-tm computed.
  const plans = new Map();
  const requireEdit = () => {
    if (!edit) throw new GitError(editOffMessage || "Edit mode is off. Start git-tm with --edit to change history.", 403);
  };

  const bool = (v) => v === "1" || v === "true";

  const routes = {
    "GET /api/repo": async () => ({ ...(await repo.info()), avatars, emails, edit }),
    "GET /api/state": async () => ({ fingerprint: await repo.fingerprint() }),
    "GET /api/history": async (q) => {
      const res = await repo.log({
        ref: q.get("rev") || undefined,
        skip: Number(q.get("skip")) || 0,
        limit: Number(q.get("limit")) || 300,
        message: q.get("message") || undefined,
        author: q.get("author") || undefined,
        code: q.get("code") || undefined,
        path: q.get("path") || undefined,
        follow: bool(q.get("follow")),
      });
      return { ...res, avatars: attachAvatars(avatars, res.commits) };
    },
    "GET /api/commit": async (q) => {
      const commit = await repo.commit(required(q, "rev"));
      return { commit, avatars: attachAvatars(avatars, [commit]) };
    },
    "GET /api/contains": async (q) => repo.containedIn(required(q, "rev")),
    "GET /api/files": async (q) =>
      repo.files(q.get("from") || "", required(q, "to"), { ignoreWhitespace: bool(q.get("ws")) }),
    "GET /api/patch": async (q) =>
      repo.patch(q.get("from") || "", required(q, "to"), required(q, "path"), q.get("oldPath") || undefined, {
        ignoreWhitespace: bool(q.get("ws")),
        context: q.has("context") ? Number(q.get("context")) : 3,
      }),
    "GET /api/range": async (q) => {
      const res = await repo.range(required(q, "from"), required(q, "to"));
      return { ...res, avatars: attachAvatars(avatars, res.added, res.removed, res.path) };
    },
    "GET /api/tree": async (q) => repo.tree(required(q, "rev"), q.get("path") || ""),
    "GET /api/blob": async (q) => repo.blob(required(q, "rev"), required(q, "path")),
    "GET /api/blame": async (q) => {
      const res = await repo.blame(required(q, "rev"), required(q, "path"));
      return { ...res, avatars: attachAvatars(avatars, Object.values(res.commits)) };
    },
    "GET /api/lines": async (q) => {
      const start = Number(required(q, "start"));
      const res = await repo.lineHistory({
        rev: q.get("rev") || "HEAD",
        path: required(q, "path"),
        start,
        end: q.has("end") ? Number(q.get("end")) : start,
        skip: Number(q.get("skip")) || 0,
        limit: Number(q.get("limit")) || 30,
      });
      return { ...res, avatars: attachAvatars(avatars, res.commits) };
    },
    "GET /api/reflog": async (q) => {
      const res = await repo.reflog({
        ref: q.get("rev") || "HEAD",
        skip: Number(q.get("skip")) || 0,
        limit: Number(q.get("limit")) || 200,
      });
      return { ...res, avatars: attachAvatars(avatars, res.entries) };
    },
    "GET /api/insights": async (q) => {
      const res = await repo.insights(q.get("rev") || undefined);
      return { ...res, avatars: attachAvatars(avatars, res.contributors) };
    },
    "POST /api/fetch": async () => {
      await repo.fetch();
      return { ok: true };
    },
    "GET /api/edit/backups": async () => {
      requireEdit();
      return { backups: await listBackups(repo) };
    },
    "POST /api/edit/preview": async (q, readBody) => {
      requireEdit();
      const body = await readBody();
      const plan = await planEdit(repo, {
        type: body.op,
        commit: body.commit,
        branch: body.branch || undefined,
        message: body.message,
        author: body.author,
        name: body.name,
      });
      const now = Date.now();
      for (const [k, v] of plans) if (v.expires < now) plans.delete(k);
      if (plans.size > 50) plans.delete(plans.keys().next().value);
      const token = randomBytes(16).toString("hex");
      plans.set(token, { plan, expires: now + PLAN_TTL });
      return { token, plan };
    },
    "POST /api/edit/apply": async (q, readBody) => {
      requireEdit();
      const body = await readBody();
      const entry = typeof body.token === "string" ? plans.get(body.token) : null;
      if (!entry || entry.expires < Date.now()) throw new GitError("This preview has expired. Preview the edit again.", 400);
      // A double click must not run the same edit twice (duplicate backups and log entries).
      if (entry.busy) throw new GitError("This edit is already being applied.", 409);
      entry.busy = true;
      let result;
      try {
        result = await applyEdit(repo, entry.plan, { allowPushed: body.allowPushed === true });
      } finally {
        entry.busy = false; // a failed apply (for example, unconfirmed pushed commits) can be retried
      }
      plans.delete(body.token);
      onEdit?.({ ...result, op: entry.plan.type, summary: entry.plan.summary, count: entry.plan.rewritten.length || entry.plan.added.length });
      return result;
    },
    "POST /api/edit/undo": async (q, readBody) => {
      requireEdit();
      const body = await readBody();
      const result = await undoEdit(repo, body.id, { newBranch: body.newBranch });
      onEdit?.({ ...result, op: body.newBranch ? "restore" : "undo" });
      return result;
    },
  };

  // A broken logger must never fail a request, or get the same request logged twice by the error path.
  const logRequest = (event) => {
    if (!onLog || event.path === "/api/state") return;
    try {
      onLog(event);
    } catch (err) {
      console.error(`onLog failed: ${err?.stack || err}`);
    }
  };

  return {
    /** True when `method path` is a known endpoint. */
    has: (method, path) => Object.hasOwn(routes, `${method} ${path}`),
    async handle({ method = "GET", path, query, body } = {}) {
      const started = performance.now();
      const q = query instanceof URLSearchParams ? query : new URLSearchParams(query || "");
      const route = routes[`${method} ${path}`];
      if (!route) return { status: 404, data: { error: "Unknown endpoint" } };
      const readBody = typeof body === "function" ? body : async () => checkObject(body ?? {});
      try {
        const data = emails ? await route(q, readBody) : hideEmails(await route(q, readBody));
        logRequest({ method, path, query: q, status: 200, ms: Math.round(performance.now() - started) });
        return { status: 200, data };
      } catch (err) {
        const status = err instanceof GitError ? err.status : 500;
        if (status >= 500) console.error(`${method} ${path}: ${err instanceof GitError ? err.message : err?.stack || err}`);
        logRequest({ method, path, query: q, status, ms: Math.round(performance.now() - started), error: err?.message });
        return { status, data: { error: err?.message || "Internal error", ...(err?.conflicts ? { conflicts: err.conflicts } : {}) } };
      }
    },
  };
}

export function createServer(repo, { avatars = true, emails = true, host = "127.0.0.1", edit = false, onEdit, onLog } = {}) {
  const staticCache = new Map();
  const checkHost = LOOPBACK.has(host);
  // Changing history from another device is a different risk from reading it: edit mode is local only.
  if (edit && !checkHost) throw new Error("Edit mode only works on a loopback host (127.0.0.1, localhost or ::1)");
  const api = createApiHandler(repo, { avatars, emails, edit, onEdit, onLog });

  async function serveStatic(res, pathname) {
    let rel = "index.html";
    if (pathname !== "/") {
      try {
        rel = decodeURIComponent(pathname).replace(/^\/+/, "");
      } catch {
        return send(res, 400, "Bad request");
      }
    }
    const file = path.resolve(PUBLIC_DIR, rel);
    if (!file.startsWith(PUBLIC_DIR + path.sep)) return send(res, 403, "Forbidden");
    let body = staticCache.get(file);
    if (!body) {
      body = await readFile(file).catch(() => null);
      if (!body) return send(res, 404, "Not found");
      staticCache.set(file, body);
    }
    res.writeHead(200, {
      "Content-Type": MIME[path.extname(file)] || "application/octet-stream",
      "Cache-Control": "no-cache",
      ...securityHeaders(),
    });
    res.end(body);
  }

  return http.createServer(async (req, res) => {
    try {
      if (checkHost) {
        const h = (req.headers.host || "").toLowerCase().replace(/:\d+$/, "");
        if (!LOOPBACK.has(h)) return send(res, 421, "Misdirected request");
      }
      const url = new URL(req.url, "http://localhost");
      if (!url.pathname.startsWith("/api/")) {
        if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, "Method not allowed");
        return await serveStatic(res, url.pathname);
      }
      if (!api.has(req.method, url.pathname)) return json(res, 404, { error: "Unknown endpoint" });
      // Simple CSRF guard: browsers will not send this custom header cross-origin without a preflight.
      if (req.method !== "GET" && req.headers["x-git-tm"] !== "1") return json(res, 403, { error: "Forbidden" });
      const { status, data } = await api.handle({ method: req.method, path: url.pathname, query: url.searchParams, body: () => readJson(req) });
      json(res, status, data);
    } catch (err) {
      console.error(`${req.method} ${req.url}: ${err?.stack || err}`);
      if (res.headersSent) res.destroy();
      else json(res, 500, { error: "Internal error" });
    }
  });
}

/** Read a small JSON object body. Requiring application/json also forces a CORS preflight for cross-site requests. */
async function readJson(req) {
  if (!/^application\/json(;|$)/i.test(req.headers["content-type"] || "")) throw new GitError("Expected a JSON body", 415);
  const chunks = [];
  let size = 0;
  // Keep reading past the limit (discarding) so the client gets a clean 413 instead of a reset connection.
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= MAX_BODY) chunks.push(chunk);
  }
  if (size > MAX_BODY) throw new GitError("Request body too large", 413);
  let data;
  try {
    data = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    throw new GitError("Invalid JSON body", 400);
  }
  return checkObject(data);
}

function checkObject(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new GitError("Expected a JSON object", 400);
  return data;
}

/**
 * Replace every author/committer email in a response with a stable token ("hidden:<hash>"), and
 * re-key the avatar map the same way, so avatars and colours still match but the address never
 * reaches the page. Emails written inside commit messages (Co-authored-by: lines) are left as they are.
 */
function hideEmails(value) {
  const token = (email) => (email ? `hidden:${createHash("sha256").update(String(email).toLowerCase()).digest("hex").slice(0, 12)}` : email);
  const walk = (v) => {
    if (Array.isArray(v)) return v.map(walk);
    if (!v || typeof v !== "object") return v;
    const out = {};
    for (const [k, x] of Object.entries(v)) {
      if ((k === "email" || k === "committerEmail") && typeof x === "string") out[k] = token(x);
      else if (k === "avatars" && x && typeof x === "object" && !Array.isArray(x)) {
        out[k] = Object.fromEntries(Object.entries(x).map(([e, url]) => [token(e), url]));
      } else out[k] = walk(x);
    }
    return out;
  };
  return walk(value);
}

function required(q, name) {
  const v = q.get(name);
  if (!v) throw new GitError(`Missing parameter: ${name}`, 400);
  return v;
}

function securityHeaders() {
  return {
    "Content-Security-Policy": CSP,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  };
}

function send(res, status, text) {
  res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8", ...securityHeaders() });
  res.end(text);
}

function json(res, status, data) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...securityHeaders(),
  });
  res.end(JSON.stringify(data));
}

/** Listen on the first free port starting at `port`. */
export function listen(server, port, host, attempts = 20) {
  return new Promise((resolve, reject) => {
    const tryPort = (p, left) => {
      const onError = (err) => {
        server.off("listening", onListening);
        if (err.code === "EADDRINUSE" && left > 0) tryPort(p + 1, left - 1);
        else reject(err);
      };
      const onListening = () => {
        server.off("error", onError);
        resolve(server.address().port);
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(p, host);
    };
    tryPort(port, attempts);
  });
}
