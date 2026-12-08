// Loaded first in the VS Code webview: connects the page's api() to the extension host and
// follows VS Code's colour theme unless the user picked one with the in-app toggle.
(() => {
  "use strict";
  const vscode = acquireVsCodeApi();
  // Lets app.css blend into VS Code (theme colours and fonts) instead of the standalone site look.
  document.documentElement.classList.add("in-vscode");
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
    } else if (msg.type === "navigate") {
      window.dispatchEvent(new CustomEvent("gtm-navigate", { detail: String(msg.hash ?? "") }));
    } else if (msg.type === "refresh") {
      window.dispatchEvent(new Event("gtm-refresh"));
    } else if (msg.type === "changed") {
      window.dispatchEvent(new Event("gtm-changed")); // VS Code's Git saw the repository change
    } else if (msg.type === "live") {
      window.dispatchEvent(new Event("gtm-live")); // changes will be pushed, so polling can slow down
    }
  });

  // Remember the repository and view, so VS Code can bring this tab back after a restart.
  const rootMeta = document.querySelector('meta[name="git-tm-root"]');
  const persist = () => {
    try {
      vscode.setState({ root: rootMeta ? rootMeta.getAttribute("content") : "", hash: location.hash });
    } catch {
      /* state is a convenience */
    }
  };
  persist();
  window.addEventListener("hashchange", persist);
  // Picking lines or turning blame on updates the address with replaceState (so the file isn't loaded
  // again), which fires no hashchange: save after it too, or a restart forgets the picked lines.
  const replaceState = window.history && window.history.replaceState;
  if (typeof replaceState === "function") {
    window.history.replaceState = function (...args) {
      const result = replaceState.apply(this, args);
      persist();
      return result;
    };
  }

  // VS Code cancels every click on a link in a webview, from a listener on window: an in-page link like
  // "#/compare" only scrolls to an element with that id, so the hash never changes and the tabs, sidebar
  // and commit links do nothing (keyboard shortcuts still work because they set location.hash). Keep plain
  // clicks on in-page links away from that listener, so the browser follows them as it does on the web.
  // Other links still reach VS Code, which opens them in the browser. Clicks with a modifier key would
  // try to open a new window, which a webview doesn't have, so VS Code keeps those too.
  document.addEventListener("click", (event) => {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
    if (link && link.getAttribute("href").startsWith("#")) event.stopPropagation();
  });

  const queryMeta = document.querySelector('meta[name="git-tm-initial-query"]');
  const hashMeta = document.querySelector('meta[name="git-tm-initial-hash"]');
  window.gitTmBridge = {
    initialQuery: queryMeta ? queryMeta.getAttribute("content") : "",
    initialHash: hashMeta ? hashMeta.getAttribute("content") : "",
    request({ method, path, query, body }) {
      const id = nextId++;
      return new Promise((resolve) => {
        pending.set(id, resolve);
        vscode.postMessage({ type: "request", id, method, path, query, body });
      });
    },
    /** The page has its listeners: queued File History / navigation messages can be sent now. */
    ready() {
      vscode.postMessage({ type: "ready" });
    },
    /** Open one file of a comparison in VS Code's diff editor. */
    openDiff({ from, to, path, oldPath, status }) {
      vscode.postMessage({ type: "openDiff", from: from || "", to, path, ...(oldPath ? { oldPath } : {}), ...(status ? { status } : {}) });
    },
    /** Type a git command into a terminal for this repository, without running it. */
    typeInTerminal(cmd) {
      vscode.postMessage({ type: "typeInTerminal", cmd: String(cmd) });
    },
    openFile(path, line) {
      vscode.postMessage({ type: "openFile", path, ...(Number.isInteger(line) ? { line } : {}) });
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
