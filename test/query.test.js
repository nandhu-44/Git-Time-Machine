import { test } from "node:test";
import assert from "node:assert/strict";
import { parseQuery, filterToQuery } from "../src/public/js/query.js";

test("prefixes become filters and the rest searches messages", () => {
  assert.deepEqual(parseQuery('fix crash author:"Ada Lovelace" path:src code:retry'), {
    author: "Ada Lovelace",
    path: "src",
    code: "retry",
    message: "fix crash",
  });
  assert.deepEqual(parseQuery("s:needle"), { code: "needle" });
  assert.deepEqual(parseQuery("unknown:x hello"), { message: "unknown:x hello" });
  assert.deepEqual(parseQuery(""), {});
});

test("file: is a path filter that follows renames; path: is not", () => {
  assert.deepEqual(parseQuery("file:src/app.js"), { path: "src/app.js", follow: true });
  assert.deepEqual(parseQuery("path:src/app.js"), { path: "src/app.js" });
  assert.deepEqual(parseQuery('file:"docs/a b.md"'), { path: "docs/a b.md", follow: true });
});

test("filterToQuery round-trips, keeping rename-following", () => {
  for (const f of [{ path: "src/app.js", follow: true }, { path: "docs/a b.md", follow: true }, { author: "Ada Lovelace", path: "src", message: "fix" }, { code: "x" }]) {
    assert.deepEqual(parseQuery(filterToQuery(f)), f, JSON.stringify(f));
  }
  assert.equal(filterToQuery({ path: "a b", follow: true }), 'file:"a b"');
});

test("quoted words, prefixes in any case, and colons that aren't prefixes", () => {
  assert.deepEqual(parseQuery('"fix crash" now'), { message: "fix crash now" });
  assert.deepEqual(parseQuery("AUTHOR:ada Path:src"), { author: "ada", path: "src" });
  assert.deepEqual(parseQuery("fix: crash"), { message: "fix: crash" }, "a colon ending a word");
  assert.deepEqual(parseQuery("see http://example.com"), { message: "see http://example.com" }, "an unknown prefix stays text");
  assert.deepEqual(parseQuery("author:ada author:bob"), { author: "bob" }, "the last one wins");
  assert.deepEqual(parseQuery('"unterminated quote'), { message: "unterminated quote" });
});
