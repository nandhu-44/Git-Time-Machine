// Runs vscode/webview-bridge.js against just enough DOM to click links the way a browser dispatches a
// click: listeners on the target, then document, then window, then the link's default action. VS Code's
// webview host listens on window and cancels every click on a link (handleInnerClick in its webview
// pre/index.html): in-page links only scroll, other links are handed to VS Code to open.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const BRIDGE = readFileSync(new URL("../vscode/webview-bridge.js", import.meta.url), "utf8");
const APP_CSS = readFileSync(new URL("../src/public/app.css", import.meta.url), "utf8");

function load() {
  class Element {
    constructor(tag, attrs = {}, parent = null) {
      this.tagName = tag.toUpperCase();
      this.attrs = attrs;
      this.parentElement = parent;
    }
    getAttribute(name) {
      return name in this.attrs ? this.attrs[name] : null;
    }
    closest(selector) {
      assert.equal(selector, "a[href]", "only links are looked up");
      for (let el = this; el; el = el.parentElement) if (el.tagName === "A" && el.getAttribute("href") !== null) return el;
      return null;
    }
  }
  const listeners = { document: [], window: [] };
  const on = (where) => (type, fn) => type === "click" && listeners[where].push(fn);
  const ctx = {
    Element,
    location: { hash: "" },
    acquireVsCodeApi: () => ({ postMessage() {}, setState() {} }),
    localStorage: { getItem: () => null },
    MutationObserver: class {
      observe() {}
    },
    CustomEvent: class {},
    Event: class {},
    document: {
      documentElement: { classList: { add() {} }, dataset: {} },
      body: { classList: { contains: () => false } },
      querySelector: () => null,
      addEventListener: on("document"),
    },
    addEventListener: on("window"),
    dispatchEvent: () => true,
  };
  ctx.window = ctx;
  vm.runInNewContext(BRIDGE, ctx);

  // VS Code's listener, added on window once the page has loaded.
  const opened = [];
  listeners.window.push((e) => {
    const link = e.target.closest("a[href]");
    if (!link) return;
    if (!link.getAttribute("href").startsWith("#")) opened.push(link.getAttribute("href"));
    e.preventDefault();
  });

  function click(target, mods = {}, onTarget = () => {}) {
    let stopped = false;
    let prevented = false;
    const e = {
      target,
      button: 0,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      altKey: false,
      ...mods,
      stopPropagation: () => (stopped = true),
      preventDefault: () => (prevented = true),
      get defaultPrevented() {
        return prevented;
      },
    };
    onTarget(e);
    for (const where of ["document", "window"]) {
      if (stopped) break; // stopPropagation still lets the other listeners on the same node run
      for (const fn of listeners[where]) fn(e);
    }
    const link = target.closest("a[href]");
    if (!prevented && link && link.getAttribute("href").startsWith("#")) ctx.location.hash = link.getAttribute("href");
    return { stopped, prevented };
  }

  return { location: ctx.location, opened, click, el: (tag, attrs, parent) => new Element(tag, attrs, parent) };
}

test("clicking an in-page link navigates instead of being cancelled by VS Code", () => {
  const dom = load();
  dom.click(dom.el("a", { href: "#/compare" }));
  assert.equal(dom.location.hash, "#/compare");
  // A click on something inside a link (its icon or label) counts too.
  const commit = dom.el("a", { href: "#/commit/abc123" });
  dom.click(dom.el("span", {}, dom.el("svg", {}, commit)));
  assert.equal(dom.location.hash, "#/commit/abc123");
  assert.deepEqual(dom.opened, []);
});

test("other links still go to VS Code, which opens them in the browser", () => {
  const dom = load();
  const { stopped } = dom.click(dom.el("a", { href: "https://github.com/example/demo/commit/abc123", target: "_blank" }));
  assert.equal(stopped, false);
  assert.deepEqual(dom.opened, ["https://github.com/example/demo/commit/abc123"]);
  assert.equal(dom.location.hash, "");
});

test("modified clicks, clicks outside links and clicks the page cancels are left alone", () => {
  const dom = load();
  const tab = dom.el("a", { href: "#/reflog" });
  for (const mod of ["ctrlKey", "metaKey", "shiftKey", "altKey"]) assert.equal(dom.click(tab, { [mod]: true }).stopped, false, mod);
  assert.equal(dom.location.hash, "", "VS Code cancels these: a webview has no new windows to open");
  assert.equal(dom.click(dom.el("button")).stopped, false);
  dom.click(tab, {}, (e) => e.preventDefault());
  assert.equal(dom.location.hash, "", "the page's own handler wins, as in a browser");
});

test("in VS Code, a mouse click leaves no focus outline; keyboard focus keeps one", () => {
  assert.match(APP_CSS, /html\.in-vscode :is\(a, input, select, textarea\):focus:not\(:focus-visible\) \{\s*outline: none;/);
  assert.match(APP_CSS, /html\.in-vscode :focus-visible \{\s*outline: 1px solid var\(--vscode-focusBorder\);/);
});

test("the address is saved for restarts after replaceState too, as picking lines uses it", () => {
  const saved = [];
  const location = { hash: "#/commit/abc/files/a.js" };
  const history = {
    replaceState(_state, _title, url) {
      location.hash = url;
    },
  };
  const ctx = {
    location,
    history,
    acquireVsCodeApi: () => ({ postMessage() {}, setState: (s) => saved.push(s.hash) }),
    localStorage: { getItem: () => null },
    MutationObserver: class {
      observe() {}
    },
    CustomEvent: class {},
    Event: class {},
    document: {
      documentElement: { classList: { add() {} }, dataset: {} },
      body: { classList: { contains: () => false } },
      querySelector: () => null,
      addEventListener() {},
    },
    addEventListener() {},
    dispatchEvent: () => true,
  };
  ctx.window = ctx;
  vm.runInNewContext(BRIDGE, ctx);
  assert.deepEqual(saved, ["#/commit/abc/files/a.js"], "saved when the page loads");
  history.replaceState(null, "", "#/commit/abc/files/a.js?lines=4-9&blame=1");
  assert.equal(location.hash, "#/commit/abc/files/a.js?lines=4-9&blame=1", "the address still changes");
  assert.equal(saved.at(-1), "#/commit/abc/files/a.js?lines=4-9&blame=1", "and the new one is saved");
});
