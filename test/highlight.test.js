import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_LINE_LENGTH, detectLanguage, tokenizeLine, highlightLine } from "../src/public/js/highlight.js";
import { renderPatch } from "../src/public/js/diff.js";

test("detectLanguage resolves extensions and special filenames", () => {
  assert.equal(detectLanguage("src/public/js/diff.js"), "js");
  assert.equal(detectLanguage("components/App.TSX"), "js");
  assert.equal(detectLanguage("scripts/run.py"), "py");
  assert.equal(detectLanguage("cmd/main.go"), "go");
  assert.equal(detectLanguage("src/lib.rs"), "rs");
  assert.equal(detectLanguage("include/header.hpp"), "c");
  assert.equal(detectLanguage("Main.java"), "java");
  assert.equal(detectLanguage("Dockerfile"), "dockerfile");
  assert.equal(detectLanguage("docker/Dockerfile.prod"), "dockerfile");
  assert.equal(detectLanguage("Makefile"), "sh");
  assert.equal(detectLanguage(".env.local"), "sh");
  assert.equal(detectLanguage("styles/app.css"), "css");
  assert.equal(detectLanguage("package.json"), "json");
  assert.equal(detectLanguage(".github/workflows/ci.yml"), "yaml");
  assert.equal(detectLanguage("migrations/001.sql"), "sql");
  assert.equal(detectLanguage("docs/index.html"), "html");
  assert.equal(detectLanguage("README.md"), "md");
  assert.equal(detectLanguage("notes.txt"), null);
  assert.equal(detectLanguage("LICENSE"), null);
  assert.equal(detectLanguage(""), null);
});

test("highlights JavaScript comments, strings, keywords, numbers and functions", () => {
  const { html } = highlightLine('const n = parseInt("42", 10); // answer', "js");
  assert.match(html, /<span class="tok-keyword">const<\/span>/);
  assert.match(html, /<span class="tok-function">parseInt<\/span>/);
  assert.match(html, /<span class="tok-string">&quot;42&quot;<\/span>/);
  assert.match(html, /<span class="tok-number">10<\/span>/);
  assert.match(html, /<span class="tok-comment">\/\/ answer<\/span>/);
});

test("tracks multi-line block comments across lines", () => {
  const l1 = highlightLine("const a = 1; /* start", "js", null);
  assert.ok(l1.state);
  assert.match(l1.html, /<span class="tok-comment">\/\* start<\/span>$/);

  const l2 = highlightLine(" * middle line", "js", l1.state);
  assert.ok(l2.state);
  assert.equal(l2.html, '<span class="tok-comment"> * middle line</span>');

  const l3 = highlightLine(" */ return a;", "js", l2.state);
  assert.equal(l3.state, null);
  assert.match(l3.html, /^<span class="tok-comment"> \*\/<\/span> <span class="tok-keyword">return<\/span> a;$/);
});

test("highlights Python docstrings, decorators, keywords and comments", () => {
  const d1 = highlightLine("@dataclass", "py");
  assert.equal(d1.html, '<span class="tok-function">@dataclass</span>');

  const s1 = highlightLine('"""start docstring', "py", null);
  assert.ok(s1.state);
  const s2 = highlightLine('end""" # note', "py", s1.state);
  assert.equal(s2.state, null);
  assert.match(s2.html, /^<span class="tok-string">end&quot;&quot;&quot;<\/span> <span class="tok-comment"># note<\/span>$/);
});

test("highlights HTML tags, attributes, values and comments while escaping angle brackets", () => {
  const { html } = highlightLine('<script type="module">alert("x")</script>', "html");
  assert.ok(!html.includes("<script"));
  assert.ok(html.includes('&lt;<span class="tok-tag">script</span> <span class="tok-attr">type</span>=<span class="tok-string">&quot;module&quot;</span>&gt;'));
  assert.ok(html.includes('&lt;/<span class="tok-tag">script</span>&gt;'));
});

test("highlights JSON keys differently from string values", () => {
  const { html } = highlightLine('  "version": "1.1.2", "private": false, "count": 3', "json");
  assert.match(html, /<span class="tok-attr">&quot;version&quot;<\/span>/);
  assert.match(html, /<span class="tok-string">&quot;1\.1\.2&quot;<\/span>/);
  assert.match(html, /<span class="tok-keyword">false<\/span>/);
  assert.match(html, /<span class="tok-number">3<\/span>/);
});

test("highlights CSS, YAML, SQL, Rust and Markdown", () => {
  assert.match(highlightLine("  color: var(--accent); /* main */", "css").html, /tok-attr.*tok-function.*tok-attr.*tok-comment/);
  assert.match(highlightLine("  name: git-tm # pkg", "yaml").html, /tok-attr.*tok-comment/);
  assert.match(highlightLine("select count(*) from commits where id = 5;", "sql").html, /tok-keyword.*tok-function.*tok-keyword.*tok-number/);
  // Rust lifetime 'a must not swallow the rest of the line as a string.
  const rs = highlightLine("fn get<'a>(s: &'a str) -> Option<char> { Some('x') }", "rs").html;
  assert.match(rs, /<span class="tok-keyword">fn<\/span>/);
  assert.match(rs, /<span class="tok-type">str<\/span>/);
  assert.match(rs, /<span class="tok-string">&#39;x&#39;<\/span>/);

  const m1 = highlightLine("```js", "md", null);
  assert.ok(m1.state);
  const m2 = highlightLine("const x = 1;", "md", m1.state);
  assert.equal(m2.html, '<span class="tok-string">const x = 1;</span>');
  const m3 = highlightLine("```", "md", m2.state);
  assert.equal(m3.state, null);
});

test("escapes all HTML special characters in highlighted and plain lines", () => {
  const payload = `<img src=x onerror="alert('xss')">&`;
  for (const lang of ["js", "html", "py", null]) {
    const { html } = highlightLine(payload, lang);
    assert.ok(!html.includes("<img"), `raw <img leaked for lang=${lang}`);
    assert.ok(html.includes("&lt;"));
    assert.ok(html.includes("&amp;"));
  }
});

test("skips tokenizing very long lines and preserves escaping", () => {
  const long = "const " + "a".repeat(MAX_LINE_LENGTH) + "<>";
  const { tokens } = tokenizeLine(long, "js");
  assert.equal(tokens.length, 1);
  assert.equal(tokens[0][0], null);
  const { html } = highlightLine(long, "js");
  assert.ok(!html.includes("<span"));
  assert.ok(html.endsWith("&lt;&gt;"));
});

test("overlays word-diff mark cleanly even when splitting inside a token", () => {
  const line = 'const msg = "hello world";';
  // Mark just "world" inside the string token.
  const start = line.indexOf("world");
  const { html } = highlightLine(line, "js", null, { start, end: start + 5, cls: "del" });
  assert.equal(
    html,
    '<span class="tok-keyword">const</span> msg = <span class="tok-string">&quot;hello </span><mark class="del"><span class="tok-string">world</span></mark><span class="tok-string">&quot;</span>;',
  );
});

test("renderPatch highlights unified and split diffs with word-diff marks and respects line limit", () => {
  const patch = [
    "@@ -1,3 +1,3 @@",
    " const x = 1;",
    '-const msg = "hello world";',
    '+const msg = "hello earth";',
    " return x;",
  ].join("\n");

  for (const split of [false, true]) {
    const out = renderPatch(patch, { split, path: "src/app.js" });
    assert.match(out, /<span class="tok-keyword">const<\/span>/);
    assert.match(out, /<mark class="del"><span class="tok-string">world<\/span><\/mark>/);
    assert.match(out, /<mark class="ins"><span class="tok-string">earth<\/span><\/mark>/);
  }

  const cut = renderPatch(patch, { limit: 2, path: "src/app.js" });
  assert.match(cut, /Show all lines/);
  assert.ok(!cut.includes("return"));
});
