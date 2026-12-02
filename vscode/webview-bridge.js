// Loaded first in the VS Code webview: connects the page's api() to the extension host and
// follows VS Code's colour theme unless the user picked one with the in-app toggle.
(() => {
  "use strict";
  const vscode = acquireVsCodeApi();
  const pending = new Map();
  let nextId = 1;

  window.addEventListener("message", (event) => {
    const msg = event.data;
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "response" && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    } else if (msg.type === "query") {
      window.dispatchEvent(new CustomEvent("gtm-query", { detail: String(msg.query ?? "") }));
    } else if (msg.type === "refresh") {
      window.dispatchEvent(new Event("gtm-refresh"));
    }
  });

  const meta = document.querySelector('meta[name="git-tm-initial-query"]');
  window.gitTmBridge = {
    initialQuery: meta ? meta.getAttribute("content") : "",
    request({ method, path, query, body }) {
      const id = nextId++;
      return new Promise((resolve) => {
        pending.set(id, resolve);
        vscode.postMessage({ type: "request", id, method, path, query, body });
      });
    },
  };

  // Theme: a choice saved by the in-app toggle wins; otherwise mirror VS Code's theme.
  const saved = () => {
    try {
      const t = localStorage.getItem("gtm-theme");
      return t === "light" || t === "dark" ? t : null;
    } catch {
      return null; // webviews can refuse storage
    }
  };
  const vsTheme = () => {
    const c = document.body.classList;
    if (c.contains("vscode-high-contrast-light") || c.contains("vscode-light")) return "light";
    if (c.contains("vscode-dark") || c.contains("vscode-high-contrast")) return "dark";
    return null;
  };
  const sync = () => {
    if (saved()) return;
    const t = vsTheme();
    if (t) document.documentElement.dataset.theme = t;
  };
  const start = () => {
    sync();
    new MutationObserver(sync).observe(document.body, { attributes: true, attributeFilter: ["class"] });
  };
  if (document.body) start();
  else document.addEventListener("DOMContentLoaded", start, { once: true });
})();
