"use strict";
// Turns src/public/index.html into a VS Code webview page. Pure (no `vscode` import) so it can be tested.

const fs = require("node:fs");
const path = require("node:path");

const ATTR = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escAttr = (s) => String(s).replace(/[&<>"']/g, (c) => ATTR[c]);

/**
 * @param {string} indexHtml  contents of src/public/index.html
 * @param {object} o
 * @param {string} o.cspSource     webview.cspSource
 * @param {string} o.nonce         random nonce for this page
 * @param {string} o.assetBase     webview URI of src/public (no trailing slash)
 * @param {string} o.bridgeSrc     webview URI of vscode/webview-bridge.js
 * @param {string} [o.initialQuery] search to open with, e.g. `path:src/app.js`
 * @param {string} [o.initialHash]  route hash to open with, e.g. `#/compare` or `#/commit/<sha>`
 */
function renderWebviewHtml(indexHtml, { cspSource, nonce, assetBase, bridgeSrc, initialQuery = "", initialHash = "", root = "" }) {
  if (!/^[A-Za-z0-9+/=_-]{16,}$/.test(nonce)) throw new Error("renderWebviewHtml: the nonce must be at least 16 base64 characters");
  const base = assetBase.replace(/\/+$/, "");
  const csp = [
    "default-src 'none'",
    // cspSource lets main.js load its ES module imports (./ui.js, ./history.js…); no inline scripts.
    `script-src 'nonce-${nonce}' ${cspSource}`,
    // The app sets style attributes (graph lanes, avatar colours), so inline styles stay allowed.
    `style-src ${cspSource} 'unsafe-inline'`,
    `img-src ${cspSource} data: https://avatars.githubusercontent.com https://www.gravatar.com`,
    `font-src ${cspSource}`,
    "connect-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");

  let out = indexHtml
    // Root-relative asset URLs (/app.css, /js/main.js, /logo.svg) become webview URIs.
    .replace(/(\s(?:src|href))="\/(?!\/)([^"]*)"/g, (_, attr, rel) => `${attr}="${base}/${rel}"`)
    // Every script carries the nonce.
    .replace(/<script\b(?![^>]*\bnonce=)/g, `<script nonce="${nonce}"`);

  const head =
    `\n    <meta http-equiv="Content-Security-Policy" content="${escAttr(csp)}" />` +
    `\n    <meta name="git-tm-initial-query" content="${escAttr(initialQuery)}" />` +
    `\n    <meta name="git-tm-initial-hash" content="${escAttr(initialHash)}" />` +
    `\n    <meta name="git-tm-root" content="${escAttr(root)}" />` +
    `\n    <script nonce="${nonce}" src="${escAttr(bridgeSrc)}"></script>`;
  if (!/<head>/i.test(out)) throw new Error("renderWebviewHtml: no <head> in index.html");
  // Right after <meta charset>, so the policy and the bridge come before any other script.
  out = /<meta charset[^>]*>/i.test(out) ? out.replace(/(<meta charset[^>]*>)/i, `$1${head}`) : out.replace(/<head>/i, `<head>${head}`);
  return out;
}

/** The search for one file's history (following renames), quoted when the path has spaces. */
function fileHistoryQuery(relPath) {
  const p = relPath.split("\\").join("/");
  return /\s/.test(p) ? `file:"${p}"` : `file:${p}`;
}

/**
 * The page's route to the history of some lines of a file at a commit, as linesHash() in
 * src/public/js/lines.js writes it (a browser module, so not loaded here). `relPath` uses "/" as
 * repoRelativePath() gives it; a backslash is part of a name (Linux allows them). `local` is where the
 * same lines are in the editor when uncommitted changes moved them. `fn` names the function they are.
 */
function lineHistoryHash({ rev, path: relPath, start, end = start, local = null, fn = null }) {
  const range = (r) => (r.start === (r.end ?? r.start) ? `${r.start}` : `${r.start}-${r.end}`);
  const file = relPath.split("/").map(encodeURIComponent).join("/");
  const q = `lines=${range({ start, end })}${local ? `&local=${range(local)}` : ""}${fn ? `&fn=${encodeURIComponent(fn)}` : ""}`;
  return `#/lines/${encodeURIComponent(rev)}/${file}?${q}`;
}

/** realpath that falls back to path.resolve for paths that don't exist (yet). */
function realOrResolved(p, pathMod = path) {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return pathMod.resolve(p);
  }
}

/**
 * `file` relative to `root` with forward slashes, comparing real paths so symlinks (macOS /tmp →
 * /private/tmp, a workspace opened through a link) and Windows drive-letter case don't matter.
 * Returns null when the file is outside the repository or is the root itself.
 */
function repoRelativePath(root, file, pathMod = path) {
  const r = realOrResolved(root, pathMod);
  const f = realOrResolved(file, pathMod);
  const rel = pathMod.relative(r, f);
  if (!rel || rel.startsWith("..") || pathMod.isAbsolute(rel)) return null;
  return rel.split(pathMod.sep).join("/");
}

const METHODS = new Set(["GET", "POST"]);

/** A message from the page is data, not code: accept only well-formed API requests. */
function isRequest(msg) {
  return Boolean(
    msg &&
    typeof msg === "object" &&
    msg.type === "request" &&
    Number.isInteger(msg.id) &&
    METHODS.has(msg.method) &&
    typeof msg.path === "string" &&
    /^\/api\/[a-z/]+$/.test(msg.path) &&
    (msg.query === undefined || typeof msg.query === "string") &&
    (msg.body === undefined || (msg.body !== null && typeof msg.body === "object" && !Array.isArray(msg.body)))
  );
}

/** Accept only safe openFile requests from the webview. */
function isOpenFileMessage(msg) {
  return Boolean(
    msg &&
    typeof msg === "object" &&
    msg.type === "openFile" &&
    typeof msg.path === "string" &&
    msg.path.length > 0 &&
    !msg.path.includes("\0") &&
    (msg.line === undefined || (Number.isInteger(msg.line) && msg.line >= 1))
  );
}

/** A repository-relative path from the page: no NUL, not absolute, no ".." segment. */
function isRelPath(p) {
  return (
    typeof p === "string" &&
    p.length > 0 &&
    p.length <= 4096 &&
    !p.includes("\0") &&
    !path.posix.isAbsolute(p) &&
    !path.win32.isAbsolute(p) &&
    !p.split(/[\\/]/).includes("..")
  );
}

/** A revision from the page: "" (nothing / the empty tree) or a short ref-like string; git validates it. */
const isRevArg = (r) => typeof r === "string" && r.length <= 256 && !r.startsWith("-") && !/[\0\s]/.test(r);

const SAFE_WORD = /^[A-Za-z0-9._/@{}+-]+$/;
const TERMINAL_SUBCOMMANDS = new Set(["switch", "tag", "cherry-pick", "revert", "branch"]);

/**
 * A git command the page may type into a terminal: plain words only (no quotes, $, ;, &, |, < >, `),
 * so whatever shell the terminal runs, typing it can't do more than it says. It is never run for the user.
 */
function isTerminalCommand(msg) {
  if (!msg || typeof msg !== "object" || msg.type !== "typeInTerminal" || typeof msg.cmd !== "string" || msg.cmd.length > 300) return false;
  const words = msg.cmd.split(" ");
  return words.length >= 3 && words[0] === "git" && TERMINAL_SUBCOMMANDS.has(words[1]) && words.slice(2).every((w) => SAFE_WORD.test(w));
}

/** Accept only well-formed "open this file's diff in VS Code" requests from the webview. */
function isOpenDiffMessage(msg) {
  return Boolean(
    msg &&
      typeof msg === "object" &&
      msg.type === "openDiff" &&
      isRelPath(msg.path) &&
      (msg.oldPath === undefined || msg.oldPath === null || isRelPath(msg.oldPath)) &&
      isRevArg(msg.from) &&
      isRevArg(msg.to) &&
      msg.to !== "" &&
      (msg.status === undefined || /^[AMDRCTU?]$/.test(msg.status)),
  );
}

/**
 * What each side of a native diff shows, as { rev, path } (rev "" means empty, rev "file" means the
 * file on disk). Added and untracked files have an empty left side, deleted ones an empty right side,
 * and renames show the old path on the left.
 */
function diffSides({ from, to, path: p, oldPath, status }, { worktree = "WORKTREE" } = {}) {
  const added = status === "A" || status === "?";
  const deleted = status === "D";
  const left = { rev: added ? "" : from || "", path: oldPath || p };
  const right = deleted ? { rev: "", path: p } : to === worktree ? { rev: "file", path: p } : { rev: to, path: p };
  return { left, right };
}

/** Resolve a repository-relative path and return null if it escapes the repository root. */
function resolveRepoFile(repoRoot, relPath) {
  if (!repoRoot || !relPath || typeof relPath !== "string" || relPath.includes("\0")) return null;
  if (path.isAbsolute(relPath)) return null;
  const root = path.resolve(repoRoot);
  const full = path.resolve(root, relPath);
  const rel = path.relative(root, full);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
  return full;
}

/**
 * Edit mode comes from user settings only; a workspace's .vscode/settings.json must never be able to
 * turn it on. In a remote window (SSH, WSL, Codespaces) VS Code reports the user setting merged with
 * the remote machine's settings as `globalValue`, so remote machine settings are honoured too.
 * (WorkspaceConfiguration.inspect() has no separate remote field.)
 */
function isEditModeEnabled(inspected) {
  return inspected?.globalValue === true;
}

/** Parse `git blame -L N,N --porcelain` output for a single line. */
function parsePorcelainBlameLine(stdout) {
  if (!stdout || typeof stdout !== "string") return null;
  const lines = stdout.split(/\r?\n/);
  // SHA-1 (40) or SHA-256 (64) object names.
  const head = lines[0]?.match(/^([0-9a-f]{40}|[0-9a-f]{64})\s/);
  if (!head) return null;
  const hash = head[1];
  const uncommitted = /^0+$/.test(hash);
  let author = "";
  let time = 0;
  let summary = "";
  for (let i = 1; i < lines.length; i++) {
    const l = lines[i];
    if (l.startsWith("\t")) break;
    if (l.startsWith("author ")) author = l.slice(7);
    else if (l.startsWith("author-time ")) time = Number(l.slice(12)) || 0;
    else if (l.startsWith("summary ")) summary = l.slice(8);
  }
  return { hash, author: author || "Unknown", time, summary, uncommitted };
}

/** Format a compact relative age + author + summary string for inline editor blame. */
/** "just now", "5m ago", "3h ago", "2d ago", "4mo ago", "1y ago". */
function shortAge(timeSec, nowSec = Math.floor(Date.now() / 1000)) {
  const diff = Math.max(0, nowSec - (timeSec || nowSec));
  if (diff < 60) return "just now";
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  if (diff < 2592000) return `${Math.floor(diff / 86400)}d ago`;
  if (diff < 31536000) return `${Math.floor(diff / 2592000)}mo ago`;
  return `${Math.floor(diff / 31536000)}y ago`;
}

function formatInlineBlame(info, nowSec = Math.floor(Date.now() / 1000)) {
  if (!info) return "";
  if (info.uncommitted) return "You, uncommitted";
  const age = shortAge(info.time, nowSec);
  const subj = info.summary.length > 64 ? `${info.summary.slice(0, 61)}…` : info.summary;
  return subj ? `${info.author}, ${age} · ${subj}` : `${info.author}, ${age}`;
}

/** Escape text so it shows literally in a MarkdownString: commit authors and subjects are untrusted. */
function escapeMarkdown(text) {
  return String(text ?? "").replace(/[\\`*_{}\[\]()<>#+\-.!|~]/g, "\\$&").replace(/\r?\n/g, " ");
}

/** The commands the inline blame hover may run; the hover is trusted for these only. */
const HOVER_COMMANDS = ["gitTm.openCommit", "gitTm.openFileHistory", "gitTm.openLineHistory"];

/**
 * Markdown for the inline blame hover on editor line `line`. Everything from the commit is escaped, so
 * a crafted author name or subject can't add links; the only links are the ones built here.
 */
function inlineBlameHoverMarkdown(info, { root, fileUri, dateText = "", line = 0 }) {
  if (!info) return "";
  if (info.uncommitted) return "**Uncommitted changes**";
  const openCommitArgs = encodeURIComponent(JSON.stringify([{ root, hash: info.hash }]));
  const fileHistArgs = encodeURIComponent(JSON.stringify([fileUri]));
  const lineHistArgs = encodeURIComponent(JSON.stringify([fileUri, line]));
  return [
    `**${escapeMarkdown(info.author)}**${dateText ? ` · ${escapeMarkdown(dateText)}` : ""}`,
    info.summary ? escapeMarkdown(info.summary) : "",
    `\`${info.hash.slice(0, 7)}\` — [Open commit in Git Time Machine](command:gitTm.openCommit?${openCommitArgs}) · [File History](command:gitTm.openFileHistory?${fileHistArgs})${
      Number.isSafeInteger(line) && line >= 1 ? ` · [Line History](command:gitTm.openLineHistory?${lineHistArgs})` : ""
    }`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** A commit id from a command argument: full SHA-1 or SHA-256, or an abbreviation of at least 7. */
const isCommitId = (hash) => typeof hash === "string" && /^[0-9a-f]{7,64}$/i.test(hash);

/**
 * Like resolveRepoFile, but also follows symlinks: a link inside the repository that points
 * outside it is refused. Returns the real path, or null.
 */
function resolveRepoFileReal(repoRoot, relPath) {
  const full = resolveRepoFile(repoRoot, relPath);
  if (!full) return null;
  let realRoot;
  let realFull;
  try {
    realRoot = fs.realpathSync(repoRoot);
    realFull = fs.realpathSync(full);
  } catch {
    return null; // missing file
  }
  const rel = path.relative(realRoot, realFull);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
  return realFull;
}

module.exports = {
  shortAge,
  isTerminalCommand,
  isOpenDiffMessage,
  diffSides,
  repoRelativePath,
  escapeMarkdown,
  HOVER_COMMANDS,
  inlineBlameHoverMarkdown,
  isCommitId,
  resolveRepoFileReal,
  renderWebviewHtml,
  fileHistoryQuery,
  lineHistoryHash,
  isRequest,
  isOpenFileMessage,
  resolveRepoFile,
  isEditModeEnabled,
  parsePorcelainBlameLine,
  formatInlineBlame,
};
