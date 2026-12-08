#!/usr/bin/env node
// Builds docs/api.html, the API reference, from the TypeScript declarations in src/types (their doc
// comments, @param, @returns and @example tags) and from the modules themselves (which entry point
// exports what). Run it after changing the types:
//
//   node docs/build-api.mjs
//
// test/docs-api.test.js fails when api.html is out of date, and runs the examples. Nothing here ships:
// the package is src/, and this is a plain script, like build-vsix.mjs.

import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Windows checkouts can turn LF into CRLF; the page is the same either way.
const read = (file) => readFileSync(path.join(ROOT, file), "utf8").replace(/\r\n/g, "\n");
const SOURCE = "https://github.com/nandhu-44/Git-Time-Machine/blob/main/";

/** The declaration files, with the entry point and implementation each one describes. */
const MODULES = [
  { file: "git.d.ts", entry: "git-tm/git", impl: "src/git.js" },
  { file: "server.d.ts", entry: "git-tm/server", impl: "src/server.js" },
  { file: "edit.d.ts", entry: "git-tm/edit", impl: "src/edit.js" },
  { file: "graph.d.ts", entry: "git-tm/graph", impl: "src/public/js/graph.js" },
];

/** The sidebar's groups of functions and values, in reading order. */
const GROUPS = [
  { id: "repository", title: "Repository", names: ["openRepo", "Repo", "git", "checkRev", "webUrl", "GitError", "WORKTREE", "INDEX"] },
  { id: "server", title: "Web server", names: ["createServer", "createApiHandler", "listen"] },
  { id: "edit", title: "Edit mode", names: ["planEdit", "applyEdit", "listBackups", "undoEdit", "EDIT_OPS"] },
  { id: "graph", title: "Commit graph", names: ["createLayout", "layout", "rowSvg", "LANE_W"] },
];
const TYPE_GROUPS = { "git.d.ts": "Repository types", "server.d.ts": "Server types", "edit.d.ts": "Edit types", "graph.d.ts": "Graph types" };

/** The quick start on the page, which the tests run too. */
export const QUICK_START = `import { openRepo } from "git-tm";

const repo = await openRepo(".");

// History, newest first
const { commits } = await repo.log({ limit: 10 });
for (const c of commits) console.log(c.hash.slice(0, 7), c.subject);

// What the last commit changed
const { files } = await repo.files("HEAD~1", "HEAD");
const { patch } = await repo.patch("HEAD~1", "HEAD", files[0].path, files[0].oldPath);

// Who wrote each line of a file, and how its first lines came to be
const { lines, commits: authors } = await repo.blame("HEAD", "README.md");
const history = await repo.lineHistory({ path: "README.md", start: 1, end: 5 });`;

// ------------------------------------------------------------------ parsing

/** A doc comment's text and tags. */
function parseDoc(raw) {
  const body = raw
    .replace(/^\s*\/\*\*/, "")
    .replace(/\*\/\s*$/, "")
    .split("\n")
    .map((l) => l.replace(/^\s*\* ?/, ""))
    .join("\n")
    .trim();
  const doc = { text: "", params: {}, returns: "", examples: [], throws: "" };
  const parts = body.split(/^(?=@\w+)/m);
  doc.text = parts[0].trim().replace(/\s*\n\s*/g, " ");
  for (const part of parts.slice(1)) {
    const tag = /^@(\w+)\s*/.exec(part);
    const rest = part.slice(tag[0].length);
    if (tag[1] === "param") {
      const m = /^(\w+)\s*([\s\S]*)$/.exec(rest);
      if (m) doc.params[m[1]] = m[2].trim().replace(/\s*\n\s*/g, " ");
    } else if (tag[1] === "returns") doc.returns = rest.trim().replace(/\s*\n\s*/g, " ");
    else if (tag[1] === "throws") doc.throws = rest.trim().replace(/\s*\n\s*/g, " ");
    else if (tag[1] === "example") doc.examples.push(rest.replace(/\s+$/, ""));
  }
  return doc;
}

/** Split on commas that aren't inside brackets or strings. */
function splitTop(s, sep = ",") {
  const out = [];
  let depth = 0;
  let quote = null;
  let cur = "";
  for (const ch of s) {
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if ("(<{[".includes(ch)) depth++;
    else if (")>}]".includes(ch) && !(ch === ">" && cur.endsWith("="))) depth--;
    if (ch === sep && depth === 0 && !quote) {
      out.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** `name<T>(a: A, b?: B): R` as { generics, params: [{ name, optional, type }], returns }. */
function parseCallable(s) {
  let i = 0;
  let generics = "";
  if (s[0] === "<") {
    let d = 0;
    for (; i < s.length; i++) {
      if (s[i] === "<") d++;
      else if (s[i] === ">" && --d === 0) break;
    }
    generics = s.slice(0, ++i);
  }
  let d = 0;
  let j = i;
  for (; j < s.length; j++) {
    if (s[j] === "(") d++;
    else if (s[j] === ")" && --d === 0) break;
  }
  const inner = s.slice(i + 1, j);
  const returns = s.slice(j + 1).replace(/^\s*:\s*/, "").replace(/;\s*$/, "").trim();
  const params = splitTop(inner).map((p) => {
    const m = /^(\.\.\.)?(\w+)(\?)?\s*:\s*([\s\S]+)$/.exec(p);
    return m ? { name: (m[1] || "") + m[2], optional: Boolean(m[3]), type: m[4].trim() } : { name: p, optional: false, type: "" };
  });
  return { generics, params, returns };
}

/** The members of an interface or class body: properties, methods and constructors. */
function parseMembers(lines, startLine) {
  const members = [];
  let doc = null;
  for (let k = 0; k < lines.length; k++) {
    const t = lines[k].trim();
    if (t.startsWith("/**")) {
      let raw = t;
      while (!raw.includes("*/")) raw += `\n${lines[++k]}`;
      doc = parseDoc(raw);
      continue;
    }
    if (!t || t.startsWith("//")) continue;
    const line = startLine + k;
    const method = /^(constructor|\w+)(\?)?(?=[<(])/.exec(t);
    const prop = /^(readonly\s+)?(\w+)(\?)?\s*:\s*([\s\S]+?);?$/.exec(t);
    if (method) members.push({ kind: method[1] === "constructor" ? "constructor" : "method", name: method[1], line, doc, ...parseCallable(t.slice(method[0].length)) });
    else if (prop) members.push({ kind: "property", name: prop[2], readonly: Boolean(prop[1]), optional: Boolean(prop[3]), type: prop[4].trim(), line, doc });
    doc = null;
  }
  return members;
}

/** The declarations in a .d.ts file, with their doc comments and line numbers. */
export function parseDts(text, file) {
  const lines = text.split("\n");
  const decls = [];
  let doc = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const t = line.trim();
    if (t.startsWith("/**")) {
      let raw = line;
      while (!raw.includes("*/")) raw += `\n${lines[++i]}`;
      doc = parseDoc(raw);
      continue;
    }
    let m;
    const at = { file, line: i + 1, doc };
    if ((m = /^export const (\w+)\s*:\s*(.+);$/.exec(t))) decls.push({ kind: "const", name: m[1], type: m[2], ...at });
    else if ((m = /^export function (\w+)/.exec(t))) {
      const sig = parseCallable(t.slice(m[0].length));
      const prev = decls.at(-1);
      // An overload: one entry with several signatures.
      if (prev?.kind === "function" && prev.name === m[1]) prev.overloads.push({ ...sig, doc });
      else decls.push({ kind: "function", name: m[1], overloads: [{ ...sig, doc }], ...at });
    } else if ((m = /^export (class|interface) (\w+)(?:<[^>]*>)?(?:\s+extends\s+([\w<>, ]+))?\s*\{$/.exec(t))) {
      let end = i + 1;
      while (lines[end].trim() !== "}") end++;
      decls.push({ kind: m[1], name: m[2], extends: m[3] || null, members: parseMembers(lines.slice(i + 1, end), i + 2), ...at });
      i = end;
    } else if ((m = /^export type (\w+)\s*=\s*(.+);$/.exec(t))) decls.push({ kind: "type", name: m[1], type: m[2], ...at });
    if (t && !t.startsWith("/**")) doc = null;
  }
  return decls;
}

/** What `import ... from "git-tm"` offers, by the root declaration file's re-exports. */
function rootTypeExports(indexText, decls) {
  const names = new Set();
  for (const m of indexText.matchAll(/^export \* from "\.\/(\w+)\.js";/gm)) for (const d of decls) if (d.file === `${m[1]}.d.ts`) names.add(d.name);
  for (const m of indexText.matchAll(/^export (?:type )?\{([^}]*)\} from/gm)) for (const n of m[1].split(",")) names.add(n.trim());
  return names;
}

// ------------------------------------------------------------------ rendering

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const slug = (s) => s.replace(/[^\w.-]/g, "-");

/** Inline text from doc comments: `code` spans, and links to declared names written as `Name`. */
function prose(text, ctx) {
  return esc(text).replace(/`([^`]+)`/g, (_, code) => {
    const name = code.replace(/\(\)$/, "");
    const target = ctx.anchors.get(name);
    return target ? `<a href="#${target}"><code>${code}</code></a>` : `<code>${code}</code>`;
  });
}

/** A type, with the names of declared types linked to their entries. Strings are left alone. */
function typeHtml(type, ctx) {
  return type.replace(/("(?:[^"\\]|\\.)*")|([A-Za-z_$][\w$]*)(\??\s*:)?|([^"A-Za-z_$]+)/g, (all, str, word, colon, other) => {
    if (str) return `<span class="tok-string">${esc(str)}</span>`;
    if (other) return esc(other);
    if (colon) return `${esc(word)}${esc(colon)}`; // a property name in an object type
    const target = ctx.types.has(word) ? ctx.anchors.get(word) : null;
    if (target) return `<a class="tok-type" href="#${target}">${word}</a>`;
    if (/^(string|number|boolean|void|null|undefined|any|object|true|false|never|unknown|readonly)$/.test(word)) return `<span class="tok-keyword">${word}</span>`;
    return `<span class="tok-type">${esc(word)}</span>`;
  });
}

function signatureHtml(name, sig, ctx, prefix = "") {
  const params = sig.params.map((p) => `${esc(p.name)}${p.optional ? "?" : ""}: ${typeHtml(p.type, ctx)}`);
  const oneLine = `${prefix}${name}${esc(sig.generics)}(${params.join(", ")}): ${typeHtml(sig.returns, ctx)}`;
  const plainLength = oneLine.replace(/<[^>]+>/g, "").length;
  const list = plainLength > 90 && params.length > 1 ? `\n  ${params.join(",\n  ")},\n` : params.join(", ");
  return `${prefix}<span class="tok-function">${esc(name)}</span>${esc(sig.generics)}(${list}): ${typeHtml(sig.returns, ctx)}`;
}

function paramsTable(sig, doc, ctx) {
  if (!sig.params.length) return "";
  const rows = sig.params
    .map(
      (p) =>
        `<tr><td><code>${esc(p.name)}</code>${p.optional ? ' <span class="opt">optional</span>' : ""}</td><td><code class="type">${typeHtml(p.type, ctx)}</code></td><td>${prose(doc?.params[p.name.replace(/^\.\.\./, "")] || "", ctx)}</td></tr>`,
    )
    .join("");
  return `<h4>Parameters</h4><div class="table-wrap"><table class="api-table"><thead><tr><th>Name</th><th>Type</th><th>Description</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

function examplesHtml(doc) {
  if (!doc?.examples.length) return "";
  return `<h4>Example</h4>${doc.examples.map((e) => `<pre><code class="language-js">${esc(e)}</code></pre>`).join("")}`;
}

const sourceLink = (d) => `<a class="api-src" href="${SOURCE}src/types/${d.file}#L${d.line}" title="Where this is declared">${esc(d.file)}:${d.line}</a>`;
const kindBadge = (kind) => `<span class="kind kind-${kind}">${kind}</span>`;

function importLine(d, ctx) {
  if (d.kind === "interface" || d.kind === "type") {
    const from = ctx.rootTypes.has(d.name) ? "git-tm" : ctx.modules.get(d.file).entry;
    return `import type { ${d.name} } from "${from}";`;
  }
  const from = ctx.rootValues.has(d.name) ? "git-tm" : ctx.modules.get(d.file).entry;
  return `import { ${d.name} } from "${from}";`;
}

function membersTable(props, ctx) {
  if (!props.length) return "";
  const rows = props
    .map(
      (p) =>
        `<tr id="${slug(`${ctx.owner}.${p.name}`)}"><td><code>${esc(p.name)}</code>${p.optional ? ' <span class="opt">optional</span>' : ""}${p.readonly ? ' <span class="opt">read-only</span>' : ""}</td><td><code class="type">${typeHtml(p.type, ctx)}</code></td><td>${prose(p.doc?.text || "", ctx)}</td></tr>`,
    )
    .join("");
  return `<h4>Properties</h4><div class="table-wrap"><table class="api-table"><thead><tr><th>Name</th><th>Type</th><th>Description</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

function returnsHtml(sig, doc, ctx) {
  if (!sig.returns || sig.returns === "void") return "";
  return `<h4>Returns</h4><p><code class="type">${typeHtml(sig.returns, ctx)}</code>${doc?.returns ? ` ${prose(doc.returns, ctx)}` : ""}</p>`;
}

function entryHtml(d, ctx) {
  const head = (kind, title, id, extra = "") =>
    `<div class="api-head">${kindBadge(kind)}<h3><a href="#${id}">${title}</a></h3>${extra}${sourceLink(d)}</div>`;
  const doc = d.doc;
  if (d.kind === "function") {
    // With overloads, the last is the general one (git()'s plain string result); the tables describe it.
    const first = d.overloads.at(-1);
    const sigs = d.overloads.map((o) => signatureHtml(d.name, o, ctx, "function ")).join("\n");
    const notes = d.overloads
      .slice(1)
      .filter((o) => o.doc?.text)
      .map((o) => `<p class="api-note">${prose(o.doc.text, ctx)}</p>`)
      .join("");
    return `<section class="api-item" id="${slug(d.name)}">${head("function", `${esc(d.name)}()`, slug(d.name))}
<pre class="api-import"><code>${esc(importLine(d, ctx))}</code></pre>
<pre class="api-sig"><code>${sigs}</code></pre>
<p>${prose(doc?.text || "", ctx)}</p>${notes}
${paramsTable(first, doc, ctx)}${returnsHtml(first, doc, ctx)}${examplesHtml(doc)}</section>`;
  }
  if (d.kind === "const") {
    return `<section class="api-item" id="${slug(d.name)}">${head("constant", esc(d.name), slug(d.name))}
<pre class="api-import"><code>${esc(importLine(d, ctx))}</code></pre>
<pre class="api-sig"><code>const <span class="tok-function">${esc(d.name)}</span>: ${typeHtml(d.type, ctx)}</code></pre>
<p>${prose(doc?.text || "", ctx)}</p>${examplesHtml(doc)}</section>`;
  }
  if (d.kind === "type") {
    return `<section class="api-item" id="${slug(d.name)}">${head("type", esc(d.name), slug(d.name))}
<pre class="api-sig"><code>type <span class="tok-function">${esc(d.name)}</span> = ${typeHtml(d.type, ctx)}</code></pre>
<p>${prose(doc?.text || "", ctx)}</p>
<pre class="api-import"><code>${esc(importLine(d, ctx))}</code></pre></section>`;
  }
  // Interfaces and classes: properties in a table; methods (Repo's) as entries of their own.
  const own = { ...ctx, owner: d.name };
  const props = d.members.filter((m) => m.kind === "property");
  const methods = d.members.filter((m) => m.kind === "method");
  const ctor = d.members.find((m) => m.kind === "constructor");
  const ext = d.extends ? ` extends ${typeHtml(d.extends, ctx)}` : "";
  const isRepo = d.name === "Repo";
  const kind = d.kind === "class" ? "class" : isRepo ? "class" : "interface";
  const lead = isRepo
    ? `<p class="api-note">You don't create a <code>Repo</code> yourself: <a href="#openRepo"><code>openRepo()</code></a> returns one.</p>`
    : `<pre class="api-import"><code>${esc(importLine(d, ctx))}</code></pre>`;
  const sig = ctor ? `<pre class="api-sig"><code>new <span class="tok-function">${esc(d.name)}</span>(${ctor.params.map((p) => `${esc(p.name)}${p.optional ? "?" : ""}: ${typeHtml(p.type, ctx)}`).join(", ")})${ext}</code></pre>` : d.extends ? `<p class="api-note">Extends ${typeHtml(d.extends, ctx)}.</p>` : "";
  const methodEntries = methods
    .map((m) => {
      const id = slug(`${d.name}.${m.name}`);
      return `<section class="api-item api-method" id="${id}"><div class="api-head">${kindBadge("method")}<h3><a href="#${id}">${isRepo ? "repo" : esc(d.name)}.${esc(m.name)}()</a></h3><a class="api-src" href="${SOURCE}src/types/${d.file}#L${m.line}" title="Where this is declared">${esc(d.file)}:${m.line}</a></div>
<pre class="api-sig"><code>${signatureHtml(m.name, m, ctx)}</code></pre>
<p>${prose(m.doc?.text || "", ctx)}</p>
${paramsTable(m, m.doc, ctx)}${returnsHtml(m, m.doc, ctx)}${examplesHtml(m.doc)}</section>`;
    })
    .join("\n");
  return `<section class="api-item${isRepo ? " api-class" : ""}" id="${slug(d.name)}">${head(kind, esc(d.name), slug(d.name))}
${lead}${sig}
<p>${prose(doc?.text || "", ctx)}</p>
${membersTable(props, own)}${examplesHtml(doc)}${methods.length ? `<h4>Methods</h4><ul class="api-methods">${methods.map((m) => `<li><a href="#${slug(`${d.name}.${m.name}`)}"><code>${esc(m.name)}()</code></a> ${prose(m.doc?.text.split(/(?<=\.)\s/)[0] || "", ctx)}</li>`).join("")}</ul>` : ""}</section>
${methodEntries}`;
}

// ------------------------------------------------------------------ the page

const HEADER = `<header class="site-header">
      <nav class="nav" aria-label="Main">
        <a class="brand" href="./"><img src="logo.svg" width="28" height="28" alt="" /><span>Git Time Machine</span></a>
        <div class="nav-links">
          <a href="guide.html">Guide</a>
          <a href="api.html" aria-current="page">API</a>
          <a href="https://marketplace.visualstudio.com/items?itemName=nandhu-44.git-tm">VS Code</a>
          <a href="https://github.com/nandhu-44/Git-Time-Machine">GitHub</a>
          <a href="https://www.npmjs.com/package/git-tm">npm</a>
        </div>
        <button class="icon-btn" id="theme-toggle" type="button" aria-label="Toggle dark mode" title="Toggle dark mode">
          <svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="5.5" /><path d="M8 2.5v11a5.5 5.5 0 0 0 0-11z" fill="currentColor" stroke="none" /></svg>
        </button>
      </nav>
    </header>`;

function overview(ctx) {
  const entries = ctx.entryPoints
    .map(({ entry, names }) => `<tr><td><code>${esc(entry)}</code></td><td>${names.map((n) => (ctx.anchors.has(n) ? `<a href="#${ctx.anchors.get(n)}"><code>${n}</code></a>` : `<code>${n}</code>`)).join(", ")}</td></tr>`)
    .join("");
  return `<section id="overview">
<h1>API reference</h1>
<p class="lede">Everything the web interface does is also a library. Open a repository and read its history, diffs, blame and line history; travel between any two commits; edit history safely, with a preview and undo; or serve the interface from your own script. An ES module with TypeScript declarations, and no dependencies.</p>
<h2 id="install">Installation</h2>
<pre><code class="language-bash">npm install git-tm</code></pre>
<p>It needs Node.js 18.3 or newer and <code>git</code> on your <code>PATH</code>. The package is ESM only. From CommonJS, use <code>await import("git-tm")</code>, or <code>require("git-tm")</code> on Node 20.19 or 22.12 and newer.</p>
<h2 id="quick-start">Quick start</h2>
<pre><code class="language-js">${esc(QUICK_START)}</code></pre>
<p>The examples below assume a <code>repo</code> from <a href="#openRepo"><code>openRepo()</code></a> like this one. Every method takes any revision git understands: a branch, a tag, a commit id or <code>HEAD~3</code>.</p>
<h2 id="entry-points">Entry points</h2>
<p><code>git-tm</code> has everything most scripts need; the others are for importing only part of it.</p>
<div class="table-wrap"><table class="api-table"><thead><tr><th>Import from</th><th>Exports</th></tr></thead><tbody>${entries}</tbody></table></div>
<h2 id="errors">Errors</h2>
<p>Methods reject with a <a href="#GitError"><code>GitError</code></a> when git fails or the input is invalid. Its <code>status</code> is an HTTP-style code: 400 for bad input (such as a revision that could be read as an option), 404 for an unknown revision or path, 504 when git takes too long.</p>
<h2 id="typescript">TypeScript</h2>
<p>The declarations ship with the package, so editors show every type and these docs as you type. Types are exported for your own code:</p>
<pre><code class="language-js">${esc('/** @param {import("git-tm").CommitSummary} c */\nconst short = (c) => `${c.hash.slice(0, 7)} ${c.subject}`;')}</code></pre>
</section>`;
}

function sidebar(ctx) {
  const link = (id, label, cls = "") => `<li><a href="#${id}"${cls ? ` class="${cls}"` : ""}>${label}</a></li>`;
  const groups = [
    `<div class="docs-group"><p>Getting started</p><ul>${link("overview", "Overview")}${link("install", "Installation")}${link("quick-start", "Quick start")}${link("entry-points", "Entry points")}${link("errors", "Errors")}${link("typescript", "TypeScript")}</ul></div>`,
  ];
  for (const g of GROUPS) {
    const items = g.names
      .map((n) => ctx.byName.get(n))
      .filter(Boolean)
      .map((d) => {
        const label = d.kind === "function" ? `${d.name}()` : d.name;
        const main = link(slug(d.name), `<code>${esc(label)}</code>`);
        if (d.name !== "Repo") return main;
        const methods = d.members.filter((m) => m.kind === "method").map((m) => link(slug(`Repo.${m.name}`), `<code>.${esc(m.name)}()</code>`, "sub"));
        return main + methods.join("");
      })
      .join("");
    groups.push(`<div class="docs-group"><p>${g.title}</p><ul>${items}</ul></div>`);
  }
  for (const [file, title] of Object.entries(TYPE_GROUPS)) {
    const items = ctx.typeDecls.filter((d) => d.file === file).map((d) => link(slug(d.name), `<code>${esc(d.name)}</code>`)).join("");
    if (items) groups.push(`<div class="docs-group"><p>${title}</p><ul>${items}</ul></div>`);
  }
  return `<aside class="docs-side" id="docs-side" aria-label="API reference">
      <div class="docs-search"><input type="search" id="docs-filter" placeholder="Search the API" aria-label="Search the API" autocomplete="off" spellcheck="false" /><kbd>/</kbd></div>
      <nav class="docs-nav">${groups.join("\n")}</nav>
      <p class="docs-empty" hidden>Nothing matches.</p>
    </aside>`;
}

/** Everything the page needs, from the declarations and the modules. */
export async function collect() {
  const decls = [];
  const modules = new Map();
  for (const m of MODULES) {
    modules.set(m.file, m);
    decls.push(...parseDts(read(`src/types/${m.file}`), m.file));
  }
  const indexText = read("src/types/index.d.ts");
  const root = await import(pathToFileURL(path.join(ROOT, "src/index.js")).href);
  const rootValues = new Set(Object.keys(root));
  const entryPoints = [{ entry: "git-tm", names: Object.keys(root).sort() }];
  for (const m of MODULES) entryPoints.push({ entry: m.entry, names: Object.keys(await import(pathToFileURL(path.join(ROOT, m.impl)).href)).sort() });
  const byName = new Map(decls.map((d) => [d.name, d]));
  const anchors = new Map(decls.map((d) => [d.name, slug(d.name)]));
  for (const d of decls) for (const mem of d.members || []) if (mem.kind === "method") anchors.set(`${d.name}.${mem.name}`, slug(`${d.name}.${mem.name}`));
  const grouped = new Set(GROUPS.flatMap((g) => g.names));
  const typeDecls = decls.filter((d) => !grouped.has(d.name) && (d.kind === "interface" || d.kind === "type"));
  const ungrouped = decls.filter((d) => !grouped.has(d.name) && !typeDecls.includes(d));
  return {
    decls,
    modules,
    byName,
    anchors,
    rootValues,
    rootTypes: rootTypeExports(indexText, decls),
    entryPoints,
    typeDecls,
    ungrouped,
    types: new Set(decls.filter((d) => ["interface", "type", "class"].includes(d.kind)).map((d) => d.name)),
  };
}

export async function buildApiHtml() {
  const ctx = await collect();
  if (ctx.ungrouped.length) throw new Error(`Add these to GROUPS in docs/build-api.mjs: ${ctx.ungrouped.map((d) => d.name).join(", ")}`);
  // Everything a module exports must be declared in src/types (AGENTS.md: keep them in sync).
  const undeclared = ctx.entryPoints.flatMap(({ entry, names }) => names.filter((n) => !ctx.byName.has(n)).map((n) => `${n} (${entry})`));
  if (undeclared.length) throw new Error(`Exported but not declared in src/types: ${undeclared.join(", ")}`);
  // And the other way: values the main entry's declarations promise must really be exported by it.
  const missing = ctx.decls.filter((d) => ["function", "const", "class"].includes(d.kind) && ctx.rootTypes.has(d.name) && !ctx.rootValues.has(d.name));
  if (missing.length) throw new Error(`Declared for "git-tm" but not exported by src/index.js: ${missing.map((d) => d.name).join(", ")}`);
  const sections = GROUPS.map((g) => {
    const items = g.names.map((n) => ctx.byName.get(n)).filter(Boolean).map((d) => entryHtml(d, ctx)).join("\n");
    return `<section class="api-group" id="${g.id}"><h2>${g.title}</h2>\n${items}</section>`;
  });
  for (const [file, title] of Object.entries(TYPE_GROUPS)) {
    const items = ctx.typeDecls.filter((d) => d.file === file).map((d) => entryHtml(d, ctx)).join("\n");
    if (items) sections.push(`<section class="api-group" id="types-${file.replace(".d.ts", "")}"><h2>${title}</h2>\n${items}</section>`);
  }
  return `<!doctype html>
<!-- Generated by docs/build-api.mjs from src/types/*.d.ts. Don't edit it by hand: change the types and run node docs/build-api.mjs. -->
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>API reference · Git Time Machine</title>
    <meta name="description" content="The git-tm JavaScript API: open a repository, read history, diffs, blame and line history, travel between commits, edit history safely, and serve the web interface. Every function, method and type." />
    <meta name="color-scheme" content="light dark" />
    <link rel="canonical" href="https://git-time-machine.js.org/api.html" />
    <link rel="icon" href="logo.svg" type="image/svg+xml" />
    <link rel="stylesheet" href="style.css" />
    <script src="site.js"></script>
  </head>
  <body class="docs-page">
    ${HEADER}

    <div class="docs">
    ${sidebar(ctx)}
      <main class="docs-main content">
        <button class="docs-menu" type="button" aria-controls="docs-side" aria-expanded="false">Contents</button>
${overview(ctx)}
${sections.join("\n")}
        <p class="docs-generated">Generated from <a href="${SOURCE}src/types"><code>src/types</code></a>, the declarations your editor reads.</p>
      </main>
    </div>
  </body>
</html>
`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = path.join(ROOT, "docs/api.html");
  writeFileSync(out, await buildApiHtml());
  console.log(`Wrote ${path.relative(process.cwd(), out)}`);
}
