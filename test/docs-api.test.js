// The API reference (docs/api.html) is generated from src/types by docs/build-api.mjs. These tests keep
// it honest: the page matches the declarations, every example parses, and the read-only ones run.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { buildApiHtml, collect, QUICK_START, ROOT } from "../docs/build-api.mjs";
import * as gitTm from "../src/git.js";
import * as graph from "../src/public/js/graph.js";
import * as edit from "../src/edit.js";
import * as server from "../src/server.js";
import { makeFixture } from "./fixture.js";

const AsyncFunction = (async () => {}).constructor;
let ctx;
let fx;

before(async () => {
  ctx = await collect();
  fx = makeFixture();
});

after(() => rmSync(path.dirname(fx.repo), { recursive: true, force: true }));

/** Every example on the page, with where it's from. */
function examples() {
  const out = [{ where: "Quick start", code: QUICK_START, file: "git.d.ts" }];
  for (const d of ctx.decls) {
    for (const code of d.doc?.examples || []) out.push({ where: d.name, code, file: d.file });
    for (const o of d.overloads || []) for (const code of o.doc?.examples || []) if (o.doc !== d.doc) out.push({ where: d.name, code, file: d.file });
    for (const m of d.members || []) for (const code of m.doc?.examples || []) out.push({ where: `${d.name}.${m.name}`, code, file: d.file });
  }
  return out;
}

// Examples are written as module code without their imports (the page shows the import line).
const body = (code) => code.replace(/^import .*$/gm, "");

test("docs/api.html is up to date with src/types (run node docs/build-api.mjs)", async () => {
  // CRLF on a Windows checkout is still the same page.
  const current = readFileSync(path.join(ROOT, "docs/api.html"), "utf8").replace(/\r\n/g, "\n");
  assert.ok(current === (await buildApiHtml()), "docs/api.html is out of date: run node docs/build-api.mjs");
});

test("every function, method and constant has a description, and the main ones an example", () => {
  for (const d of ctx.decls) {
    assert.ok(d.doc?.text, `${d.name} has a description`);
    for (const m of d.members || []) if (m.kind === "method") assert.ok(m.doc?.text, `${d.name}.${m.name} has a description`);
  }
  for (const d of ctx.decls.filter((d) => d.kind === "function")) assert.ok(d.overloads[0].doc?.examples.length, `${d.name}() has an example`);
  const repo = ctx.byName.get("Repo");
  for (const m of repo.members.filter((m) => m.kind === "method" && m.name !== "fetch")) assert.ok(m.doc?.examples.length, `repo.${m.name}() has an example`);
});

test("every example parses", () => {
  const all = examples();
  assert.ok(all.length > 30, `${all.length} examples`);
  for (const { where, code } of all) {
    try {
      new AsyncFunction(body(code));
    } catch (err) {
      assert.fail(`The example for ${where} doesn't parse: ${err.message}\n${code}`);
    }
  }
});

test("the read-only examples run against a real repository", async () => {
  // Those for reading a repository and laying out the graph. Edit mode's change history and the
  // server's listen on a port, so they're only parsed above.
  const runnable = examples().filter((e) => e.file === "git.d.ts" || e.file === "graph.d.ts");
  const repo = await gitTm.openRepo(fx.repo);
  const names = { ...gitTm, ...graph, ...edit, ...server, repo, console: { log() {} } };
  const cwd = process.cwd();
  process.chdir(fx.repo); // for the examples that open "."
  try {
    for (const { where, code } of runnable) {
      const fn = new AsyncFunction(...Object.keys(names), `{\n${body(code)}\n}`); // a block, so an example can declare its own repo
      try {
        await fn(...Object.values(names));
      } catch (err) {
        // The GitError example throws on purpose, and catches it; anything else escaping is a bad example.
        assert.fail(`The example for ${where} failed: ${err.message}\n${code}`);
      }
    }
  } finally {
    process.chdir(cwd);
  }
  assert.ok(runnable.length > 20, `${runnable.length} examples ran`);
});
