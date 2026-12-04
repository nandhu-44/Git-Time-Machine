// Shared helpers: API access, escaping, formatting, avatars, toasts.

export const WORKTREE = "WORKTREE";
export const INDEX = "INDEX";

/**
 * How to show a stash: "WIP on main: 1a2b3c4 Fix it" (git's default) or "On main: my note" (with -m).
 * Returns { branch, text, wip }.
 */
export function stashLabel(message) {
  const m = String(message || "").match(/^(WIP on|On) ([^:]+): (?:[0-9a-f]{7,64} )?(.*)$/);
  if (!m) return { branch: "", text: message || "(no message)", wip: false };
  return { branch: m[2], text: m[3] || "(no message)", wip: m[1] === "WIP on" };
}

const avatarMap = Object.create(null);

/** An email to show, or "" when git-tm runs with emails hidden (the server sends "hidden:<hash>"). */
export const shownEmail = (email) => (email && !String(email).startsWith("hidden:") ? email : "");

/** Forget avatar URLs (after avatars were turned off). */
export function clearAvatars() {
  for (const k of Object.keys(avatarMap)) delete avatarMap[k];
}

// Requests that move branches. Change polling ignores results that overlap one, since git-tm
// itself made that change (see poll() in main.js).
let historyWrites = 0;
let historyWriteSeq = 0;
let ownFingerprint = null;
/**
 * { busy, seq, fingerprint }: busy while an apply or undo runs; seq changes whenever one starts or
 * ends; fingerprint is the repository state right after git-tm's latest write.
 */
export const historyWriteState = () => ({ busy: historyWrites > 0, seq: historyWriteSeq, fingerprint: ownFingerprint });

export async function api(path, params = {}, opts = {}) {
  const writes = path === "edit/apply" || path === "edit/undo";
  if (!writes) return request(path, params, opts);
  historyWrites++;
  historyWriteSeq++;
  try {
    const data = await request(path, params, opts);
    try {
      ownFingerprint = (await request("state")).fingerprint;
    } catch {
      /* the next poll may show the banner; harmless */
    }
    return data;
  } finally {
    historyWrites--;
    historyWriteSeq++;
  }
}

async function request(path, params = {}, { method = "GET", body } = {}) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "" && v !== false) qs.set(k, v === true ? "1" : String(v));
  }
  const query = qs.toString();
  // Inside the VS Code extension there is no HTTP server: requests go to the extension host over postMessage.
  const bridge = globalThis.gitTmBridge;
  if (bridge && typeof bridge.request === "function") {
    const res = await bridge.request({ method, path: `/api/${path}`, query, body });
    const data = res?.data ?? {};
    const status = res?.status ?? 500;
    if (status !== 200) throw Object.assign(new Error(data.error || `Request failed (${status})`), { status, conflicts: data.conflicts });
    if (data.avatars) Object.assign(avatarMap, data.avatars);
    return data;
  }
  const url = `/api/${path}${query ? `?${query}` : ""}`;
  let res;
  try {
    const headers = method === "GET" ? {} : { "x-git-tm": "1" };
    if (body !== undefined) headers["content-type"] = "application/json";
    res = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    // No HTTP response. Either git-tm stopped, or the browser cancelled the
    // request (ad blockers do this to URLs that look like tracking). Ask the
    // server directly to tell the two apart.
    if (await serverAlive()) {
      throw new Error("Your browser blocked this request, most likely an ad blocker or privacy extension. Allow localhost in it, then reload.");
    }
    window.dispatchEvent(new Event("gtm-offline"));
    throw Object.assign(new Error("Can't reach the git-tm server. Is it still running in your terminal?"), { offline: true });
  }
  window.dispatchEvent(new Event("gtm-online"));
  let data;
  try {
    data = await res.json();
  } catch {
    throw new Error(`Request failed (${res.status})`);
  }
  if (!res.ok) throw Object.assign(new Error(data.error || `Request failed (${res.status})`), { status: res.status, conflicts: data.conflicts });
  if (data && data.avatars) Object.assign(avatarMap, data.avatars);
  return data;
}

async function serverAlive() {
  try {
    return (await fetch("/api/state", { cache: "no-store" })).ok;
  } catch {
    return false;
  }
}

const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (ch) => ESC[ch]);

/** Tagged template that escapes interpolations unless wrapped with raw(). */
export function html(strings, ...values) {
  let out = strings[0];
  values.forEach((v, i) => {
    out += render(v) + strings[i + 1];
  });
  return new Raw(out);
}
class Raw {
  constructor(s) { this.s = s; }
  toString() { return this.s; }
}
export const raw = (s) => new Raw(String(s));
function render(v) {
  if (v instanceof Raw) return v.s;
  if (Array.isArray(v)) return v.map(render).join("");
  if (v === false || v === null || v === undefined) return "";
  return esc(v);
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export const short = (hash) => (hash === WORKTREE ? "working tree" : String(hash).slice(0, 7));

// ------------------------------------------------------------------ dates

const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto", style: "short" });
const dtf = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const df = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

export function relTime(sec) {
  const diff = sec - Date.now() / 1000;
  const abs = Math.abs(diff);
  const units = [
    [60, "second", 1],
    [3600, "minute", 60],
    [86400, "hour", 3600],
    [604800, "day", 86400],
    [2629800, "week", 604800],
    [31557600, "month", 2629800],
    [Infinity, "year", 31557600],
  ];
  for (const [limit, unit, div] of units) {
    if (abs < limit) return rtf.format(Math.round(diff / div), unit);
  }
}
export const fullDate = (sec) => dtf.format(new Date(sec * 1000));
export const dayDate = (sec) => df.format(new Date(sec * 1000));

export function plural(n, word, pluralWord = word + "s") {
  return `${n.toLocaleString()} ${n === 1 ? word : pluralWord}`;
}

export function bytes(n) {
  if (n == null) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

// ------------------------------------------------------------------ avatars

function hue(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h) % 360;
}

function initials(name) {
  const parts = String(name || "?").trim().split(/[\s._-]+/).filter(Boolean);
  const s = parts.length > 1 ? parts[0][0] + parts[parts.length - 1][0] : (parts[0] || "?").slice(0, 2);
  return s.toUpperCase();
}

/** Initials are always rendered; a remote image (if enabled) covers them once it loads. */
export function avatar(name, email, size = 20) {
  const url = email ? avatarMap[email] : null;
  return html`<span class="avatar" style="--av-h:${hue((email || name || "").toLowerCase())};--av-s:${size}px" aria-hidden="true">${initials(name)}${
    url ? html`<img src="${url}" alt="" loading="lazy" decoding="async">` : ""
  }</span>`;
}

// A failed avatar image is simply removed, revealing the initials underneath.
if (typeof document !== "undefined") {
  document.addEventListener(
    "error",
    (e) => {
      if (e.target instanceof HTMLImageElement && e.target.parentElement?.classList.contains("avatar")) e.target.remove();
    },
    true,
  );
}

// ------------------------------------------------------------------ refs

export function refBadges(refs, { max = 4 } = {}) {
  if (!refs || !refs.length) return "";
  const order = { head: 0, detached: 0, branch: 1, remote: 2, tag: 3 };
  const sorted = [...refs].sort((a, b) => order[a.type] - order[b.type]);
  const shown = sorted.slice(0, max);
  const extra = sorted.length - shown.length;
  return html`<span class="refs">${shown.map(
    (r) => html`<span class="ref ref-${r.type}" title="${r.name}">${
      r.type === "tag" ? raw(icons.tag) : r.type === "head" ? raw(icons.head) : ""
    }<span class="ref-name">${r.name}</span></span>`,
  )}${extra > 0 ? html`<span class="ref ref-more" title="${sorted.slice(max).map((r) => r.name).join(", ")}">+${extra}</span>` : ""}</span>`;
}

export const icons = {
  tag: '<svg viewBox="0 0 16 16" class="i"><path d="M2.5 2.5h5l6 6-5 5-6-6z"/><circle cx="5.5" cy="5.5" r="1" fill="currentColor"/></svg>',
  head: '<svg viewBox="0 0 16 16" class="i"><circle cx="8" cy="8" r="3" fill="currentColor"/></svg>',
  branch: '<svg viewBox="0 0 16 16" class="i"><circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="5" r="1.5"/><path d="M4.5 5v6M11.5 6.5c0 3-7 2-7 4.5"/></svg>',
  remote: '<svg viewBox="0 0 16 16" class="i"><path d="M4.5 12.5h7a3 3 0 0 0 .4-6 4 4 0 0 0-7.8 1A2.5 2.5 0 0 0 4.5 12.5z"/></svg>',
  folder: '<svg viewBox="0 0 16 16" class="i"><path d="M2 4.5v8h12v-7H8L6.5 4H2z"/></svg>',
  file: '<svg viewBox="0 0 16 16" class="i"><path d="M4 2h5l3 3v9H4z M9 2v3h3"/></svg>',
  module: '<svg viewBox="0 0 16 16" class="i"><rect x="2.5" y="2.5" width="11" height="11" rx="2"/><path d="M6 8h4"/></svg>',
  copy: '<svg viewBox="0 0 16 16" class="i"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 5.5v-3h-8v8h3"/></svg>',
  close: '<svg viewBox="0 0 16 16" class="i"><path d="M4 4l8 8M12 4l-8 8"/></svg>',
  chevron: '<svg viewBox="0 0 16 16" class="i chev"><path d="M6 4l4 4-4 4"/></svg>',
  swap: '<svg viewBox="0 0 16 16" class="i"><path d="M3 5.5h10l-3-3M13 10.5H3l3 3"/></svg>',
  external: '<svg viewBox="0 0 16 16" class="i"><path d="M9 3h4v4M13 3 7 9M11 9.5V13H3V5h3.5"/></svg>',
  before: '<svg viewBox="0 0 16 16" class="i"><path d="M6.5 4 3 7.5 6.5 11"/><path d="M3 7.5h6.5a3.5 3.5 0 0 1 0 7H8"/></svg>',
  history: '<svg viewBox="0 0 16 16" class="i"><path d="M2.5 8a5.5 5.5 0 1 0 1.6-3.9L2.5 5.7"/><path d="M2.5 2.5v3.2h3.2M8 5v3.2l2 1.3"/></svg>',
  compare: '<svg viewBox="0 0 16 16" class="i"><circle cx="4" cy="4" r="1.5"/><circle cx="12" cy="12" r="1.5"/><path d="M4 5.5V10a2 2 0 0 0 2 2h4M12 10.5V6a2 2 0 0 0-2-2H6"/></svg>',
  dot: '<svg viewBox="0 0 16 16" class="i"><circle cx="8" cy="8" r="2.5" fill="currentColor"/></svg>',
  stash: '<svg viewBox="0 0 16 16" class="i"><path d="M2.5 5.5h11v7.5h-11z M1.5 3h13v2.5h-13z M6.5 8.5h3"/></svg>',
};

// ------------------------------------------------------------------ toasts

/** Show a toast. `action` ({ label, onClick }) adds a button, for example Undo. */
export function toast(message, type = "info", ms = 3500, action = null) {
  const box = document.getElementById("toasts");
  const el = document.createElement("div");
  el.className = `toast toast-${type}`;
  el.setAttribute("role", type === "error" ? "alert" : "status");
  const text = document.createElement("span");
  text.textContent = message;
  el.append(text);
  const close = () => {
    el.classList.remove("in");
    setTimeout(() => el.remove(), 250);
  };
  if (action) {
    el.classList.add("has-action");
    const btn = document.createElement("button");
    btn.className = "btn btn-sm";
    btn.textContent = action.label;
    btn.addEventListener("click", () => {
      close();
      action.onClick();
    });
    el.append(btn);
  }
  box.append(el);
  requestAnimationFrame(() => el.classList.add("in"));
  setTimeout(close, ms);
}

export async function copyText(text, label = "Copied") {
  try {
    await navigator.clipboard.writeText(text);
    toast(label, "success", 1500);
  } catch {
    toast("Clipboard not available", "error");
  }
}

export function loading(label = "Loading") {
  return html`<div class="loading" role="status"><span class="spinner"></span>${label}</div>`;
}

export function empty(title, detail = "") {
  return html`<div class="empty"><strong>${title}</strong>${detail ? html`<span>${detail}</span>` : ""}</div>`;
}

export function errorBox(err) {
  return html`<div class="empty error"><strong>Something went wrong</strong><span>${err?.message || err}</span></div>`;
}

export const storage = {
  get(key, fallback) {
    try {
      const v = localStorage.getItem(`gtm-${key}`);
      return v === null ? fallback : JSON.parse(v);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(`gtm-${key}`, JSON.stringify(value));
    } catch {}
  },
};

// ------------------------------------------------------------------ context menu

let activeMenu = null;

export function closeContextMenu() {
  if (!activeMenu) return;
  activeMenu.cleanup();
  activeMenu = null;
}

/**
 * Show a floating context menu at the pointer location.
 * items: Array<{ label, icon?, cls?, onClick } | "sep">
 * anchorEl: where to show the menu when it was opened from the keyboard (defaults to the event target).
 */
export function openContextMenu(e, items, anchorEl = null) {
  if (typeof document === "undefined") return;
  const list = items.filter(Boolean);
  if (!list.length) return;
  e.preventDefault();
  closeContextMenu();

  const menu = document.createElement("div");
  menu.className = "ctx-menu";
  menu.setAttribute("role", "menu");
  const handlers = [];
  menu.innerHTML = String(
    html`${list.map((item) => {
      if (item === "sep") return raw('<div class="ctx-sep" role="separator"></div>');
      const idx = handlers.push(item.onClick) - 1;
      return html`<button type="button" class="ctx-item${item.cls ? ` ${item.cls}` : ""}" role="menuitem" data-idx="${idx}">${item.icon ? raw(item.icon) : ""}<span>${item.label}</span></button>`;
    })}`,
  );
  document.body.append(menu);

  // Opened from the keyboard (Shift+F10 or the Menu key) there is no pointer position: anchor to the element.
  const trigger = anchorEl || (e.target instanceof Element ? e.target : null);
  const fromKeyboard = e.clientX === 0 && e.clientY === 0 && trigger;
  const anchor = fromKeyboard ? trigger.getBoundingClientRect() : null;
  const px = anchor ? anchor.left + Math.min(24, anchor.width / 2) : e.clientX;
  const py = anchor ? anchor.bottom : e.clientY;
  const rect = menu.getBoundingClientRect();
  const x = Math.max(8, Math.min(px, window.innerWidth - rect.width - 8));
  const y = Math.max(8, Math.min(py, window.innerHeight - rect.height - 8));
  menu.style.left = `${x}px`;
  menu.style.top = `${y}px`;

  const onDown = (ev) => {
    if (!menu.contains(ev.target)) closeContextMenu();
  };
  const onKey = (ev) => {
    if (ev.key === "Escape") {
      ev.preventDefault();
      closeContextMenu();
      return;
    }
    const btns = [...menu.querySelectorAll(".ctx-item")];
    if (!btns.length) return;
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault();
      const i = btns.indexOf(document.activeElement);
      const next = ev.key === "ArrowDown" ? (i + 1) % btns.length : (i - 1 + btns.length) % btns.length;
      btns[next].focus();
    }
  };
  const onScroll = () => closeContextMenu();
  menu.addEventListener("click", (ev) => {
    const btn = ev.target.closest("[data-idx]");
    if (!btn) return;
    const fn = handlers[Number(btn.dataset.idx)];
    closeContextMenu();
    fn?.();
  });

  document.addEventListener("pointerdown", onDown, true);
  document.addEventListener("keydown", onKey, true);
  window.addEventListener("scroll", onScroll, true);
  window.addEventListener("resize", onScroll);

  const returnFocus = document.activeElement;
  if (fromKeyboard) menu.querySelector(".ctx-item")?.focus();

  activeMenu = {
    cleanup() {
      const hadFocus = menu.contains(document.activeElement);
      menu.remove();
      if (hadFocus && returnFocus instanceof HTMLElement) returnFocus.focus({ preventScroll: true });
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onScroll);
    },
  };
}
