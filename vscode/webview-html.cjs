"use strict";
// Turns src/public/index.html into a VS Code webview page. Pure (no `vscode` import) so it can be tested.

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
 */
function renderWebviewHtml(indexHtml, { cspSource, nonce, assetBase, bridgeSrc, initialQuery = "" }) {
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
    `\n    <script nonce="${nonce}" src="${escAttr(bridgeSrc)}"></script>`;
  if (!/<head>/i.test(out)) throw new Error("renderWebviewHtml: no <head> in index.html");
  // Right after <meta charset>, so the policy and the bridge come before any other script.
  out = /<meta charset[^>]*>/i.test(out) ? out.replace(/(<meta charset[^>]*>)/i, `$1${head}`) : out.replace(/<head>/i, `<head>${head}`);
  return out;
}

/** The search for one file's history, quoted when the path has spaces. */
function fileHistoryQuery(relPath) {
  const p = relPath.split("\\").join("/");
  return /\s/.test(p) ? `path:"${p}"` : `path:${p}`;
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

/**
 * Edit mode comes from user settings only; a workspace's .vscode/settings.json must never be able to
 * turn it on. In a remote window (SSH, WSL, Codespaces) VS Code reports the user setting merged with
 * the remote machine's settings as `globalValue`, so remote machine settings are honoured too.
 * (WorkspaceConfiguration.inspect() has no separate remote field.)
 */
function isEditModeEnabled(inspected) {
  return inspected?.globalValue === true;
}

module.exports = { renderWebviewHtml, fileHistoryQuery, isRequest, isEditModeEnabled };
