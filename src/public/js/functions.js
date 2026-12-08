// The function (or class) around some lines of a file, for "History of name()": line history over the
// whole function. That's what git log -L :name:file does too: it works out the function's lines in the
// starting commit, then follows those lines back. git finds functions with its diff drivers, which only
// know indented JavaScript (methods, inner functions) if the repository sets one up, so this looks for
// a header line that names a function, and its end by braces, indentation or `end`, per language.
// Pure, so node:test covers it (test/functions.test.js) and the VS Code extension can use it.

import { detectLanguage } from "./highlight.js";

const ID = "[A-Za-z_$][\\w$]*";
const re = (s) => new RegExp(s);

// Words a "name(" line may start with that aren't function names (calls, control flow).
const NOT_NAMES = new Set([
  "if", "for", "while", "switch", "catch", "return", "else", "do", "try", "with", "new", "typeof", "await",
  "yield", "sizeof", "elif", "except", "finally", "throw", "case", "delete", "void", "in", "of", "super",
  "this", "when", "foreach", "using", "lock", "fixed", "match", "loop", "unless", "until", "and", "or", "not",
]);

// [pattern, kind]; the first group is the name.
const C_LIKE_CLASS = [re(`^\\s*(?:(?:public|private|protected|internal|static|final|abstract|sealed|partial|data|open|inner|export|default)\\s+)*(?:class|struct|interface|enum|record|object|trait)\\s+(${ID})`), "class"];
const HEADERS = {
  js: [
    [re(`^\\s*(?:export\\s+)?(?:default\\s+)?(?:declare\\s+)?(?:async\\s+)?function\\s*\\*?\\s*(${ID})\\s*[(<]`), "function"],
    [re(`^\\s*(?:export\\s+)?(?:const|let|var)\\s+(${ID})\\s*(?::[^=]+)?=\\s*(?:async\\s+)?(?:function\\b|(?:\\([^)]*\\)?|${ID})\\s*(?::[^=]+)?=>|\\($)`), "function"],
    [re(`^\\s*(${ID})\\s*:\\s*(?:async\\s+)?(?:function\\b|(?:\\([^)]*\\)|${ID})\\s*=>)`), "function"],
    // obj.name = function / Foo.prototype.name = () =>, and class fields: name = (e) => {
    [re(`^\\s*(?:[\\w$]+\\.)+(${ID})\\s*=\\s*(?:async\\s+)?(?:function\\b|(?:\\([^)]*\\)?|${ID})\\s*=>)`), "function"],
    [re(`^\\s*(?:(?:public|private|protected|static|readonly|override)\\s+)*(#?${ID})\\s*(?::[^=]+)?=\\s*(?:async\\s+)?(?:function\\b|(?:\\([^)]*\\)?|${ID})\\s*(?::[^=]+)?=>)`), "method"],
    // name(args) { — a call can't end in ") {", so this is a method (or an object literal's shorthand one).
    [re(`^\\s*(?:(?:public|private|protected|static|async|get|set|override|readonly|abstract|declare)\\s+)*\\*?\\s*(#?${ID})\\s*(?:<[^>]*>)?\\s*\\((?:[^()]|\\([^()]*\\))*\\)\\s*(?::\\s*[^{=]+)?\\{\\s*$`), "method"],
    // name( with the arguments on the next lines, then ") {".
    [re(`^\\s*(?:(?:public|private|protected|static|async|get|set|override|readonly|abstract|declare)\\s+)*\\*?\\s*(#?${ID})\\s*(?:<[^>]*>)?\\s*\\(\\s*$`), "method", /^\s*\)\s*(?::\s*[^{=]+)?\{\s*$/],
    [re(`^\\s*(?:export\\s+)?(?:default\\s+)?(?:abstract\\s+)?class\\s+(${ID})`), "class"],
  ],
  py: [
    [/^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/, "function"],
    [/^\s*class\s+([A-Za-z_]\w*)/, "class"],
  ],
  go: [
    [/^\s*func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)\s*[([]/, "function"],
    [/^\s*type\s+([A-Za-z_]\w*)\s+(?:struct|interface)\b/, "class"],
  ],
  rs: [
    [/^\s*(?:pub(?:\([^)]*\))?\s+)?(?:default\s+)?(?:const\s+)?(?:async\s+)?(?:unsafe\s+)?(?:extern\s+"[^"]*"\s+)?fn\s+([A-Za-z_]\w*)/, "function"],
    [/^\s*(?:pub(?:\([^)]*\))?\s+)?(?:struct|enum|trait|mod)\s+([A-Za-z_]\w*)/, "class"],
    [/^\s*(?:unsafe\s+)?impl\b(?:<[^>]*>)?\s+(?:[\w:<>]+\s+for\s+)?([A-Za-z_][\w]*)/, "class"],
  ],
  c: [
    // A return type (and qualifiers), then name( on a line that isn't a declaration ending in ";".
    [/^\s*(?:[\w:<>,*&\[\]~]+\s+)+[*&]*\s*((?:[A-Za-z_]\w*::)*~?[A-Za-z_]\w*)\s*\([^;]*$/, "function"],
    // GNU style: the return type on the line above, the name at the start of the line. Statements are
    // indented inside functions, so name( at column 0 can only be a definition.
    [/^((?:[A-Za-z_]\w*::)*~?[A-Za-z_]\w*)\s*\([^;]*$/, "function"],
    C_LIKE_CLASS,
  ],
  java: [
    [/^\s*(?:(?:public|private|protected|internal|static|final|abstract|synchronized|native|override|open|suspend|inline|async|virtual|sealed|extern|unsafe|new|partial|mutating|fileprivate)\s+)*(?:fun|func|function)\s+(?:<[^>]*>\s*)?(?:[\w.]+\.)?([A-Za-z_]\w*)\s*[(<]/, "function"],
    [/^\s*(?:@\w+(?:\([^)]*\))?\s+)*(?:(?:public|private|protected|internal|static|final|abstract|synchronized|native|override|virtual|sealed|extern|unsafe|new|async|partial)\s+)*(?:<[^>]*>\s+)?[\w.<>,?\[\]]+\s+([A-Za-z_]\w*)\s*\([^;]*$/, "method"],
    C_LIKE_CLASS,
  ],
  rb: [
    [/^\s*def\s+(?:self\.)?([A-Za-z_]\w*[?!=]?)/, "function"],
    [/^\s*(?:class|module)\s+([A-Z][\w:]*)/, "class"],
  ],
  sh: [
    [/^\s*function\s+([A-Za-z_][\w-]*)/, "function"],
    [/^\s*([A-Za-z_][\w-]*)\s*\(\s*\)/, "function"],
  ],
};

const END_BY = { py: "indent", rb: "end" };
// Languages where '...' is a string; elsewhere it's a character (or a Rust lifetime, left alone).
const SQ_STRINGS = new Set(["js", "py", "rb", "sh", "java"]);
const HASH_COMMENTS = new Set(["py", "rb", "sh"]);
const MAX_SCAN = 20000; // lines looked through, up or down, so a huge file stays quick
const MAX_LINE = 2000; // skip minified/data lines so header regexes and string scanning never stall

/** The line's code without strings and comments (so their braces don't count); updates `st`. */
function codeOnly(line, lang, st) {
  if (line.length > MAX_LINE) return "";
  let s = line;
  let out = "";
  while (s) {
    if (st.block) {
      const close = s.indexOf("*/");
      if (close === -1) return out;
      st.block = false;
      s = s.slice(close + 2);
      continue;
    }
    if (st.tpl) {
      const close = /^(?:\\.|[^`\\])*`/.exec(s);
      if (!close) return out;
      st.tpl = false;
      s = s.slice(close[0].length);
      continue;
    }
    const reTok =
      lang === "js"
        ? /"(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\])*'?|`|\/\*|\/\/|#/
        : SQ_STRINGS.has(lang)
          ? /"(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\])*'?|`(?:\\.|[^`\\])*`?|\/\*|\/\/|#/
          : /"(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\])'|\/\*|\/\/|#/;
    const m = reTok.exec(s);
    if (!m) return out + s;
    out += s.slice(0, m.index);
    const tok = m[0];
    if (tok === "/*") {
      st.block = true;
      s = s.slice(m.index + 2);
    } else if (tok === "`") {
      st.tpl = true;
      s = s.slice(m.index + 1);
    } else if (tok === "//" || (tok === "#" && HASH_COMMENTS.has(lang))) {
      return out;
    } else {
      if (tok === "#") out += "#";
      s = s.slice(m.index + tok.length);
    }
  }
  return out;
}

/** The last line (0-based) of the brace block a header at `h` opens, or -1 if it opens none. */
function braceEnd(lines, h, lang) {
  const st = { block: false, tpl: false };
  let depth = 0;
  let parens = 0; // inside the parameter list, a "," doesn't end anything
  let opened = false;
  for (let i = h; i < lines.length && i < h + MAX_SCAN; i++) {
    const code = codeOnly(lines[i], lang, st);
    for (const ch of code) {
      if (ch === "(") parens++;
      else if (ch === ")") parens--;
      else if (ch === "{") {
        depth++;
        opened = true;
      } else if (ch === "}") {
        depth--;
        if (opened && depth <= 0) return i;
      }
    }
    if (!opened) {
      // A body without braces: an arrow function's expression, or a declaration. It ends with the
      // statement; a header that runs on for more than a few lines without a brace opens nothing.
      if (parens <= 0 && /[;,]\s*$/.test(code)) return i;
      if (i - h >= 4) return -1;
    }
  }
  return -1;
}

const indentOf = (line) => /^[ \t]*/.exec(line)[0].length;

/** Track Python triple-quoted strings across lines so flush-left lines inside them don't end a block. */
function scanTriple(line, quote) {
  if (line.length > MAX_LINE) return quote;
  for (let k = 0; k < line.length; ) {
    if (quote) {
      if (line[k] === "\\") {
        k += 2;
      } else if (line.startsWith(quote, k)) {
        quote = null;
        k += 3;
      } else {
        k++;
      }
    } else if (line[k] === "#") {
      break;
    } else if (line.startsWith('"""', k) || line.startsWith("'''", k)) {
      quote = line.slice(k, k + 3);
      k += 3;
    } else if (line[k] === '"' || line[k] === "'") {
      const q = line[k++];
      while (k < line.length && line[k] !== q) k += line[k] === "\\" ? 2 : 1;
      if (k < line.length) k++;
    } else {
      k++;
    }
  }
  return quote;
}

/** The last line of a block that ends where the indentation falls back to the header's (Python). */
function indentEnd(lines, h, lang) {
  const st = { block: false, tpl: false };
  const base = indentOf(lines[h]);
  // The header itself can run over several lines (arguments), until its ":" outside brackets.
  let i = h;
  let depth = 0;
  for (; i < lines.length && i < h + 50; i++) {
    for (const ch of codeOnly(lines[i], lang, st)) {
      if ("([{".includes(ch)) depth++;
      else if (")]}".includes(ch)) depth--;
    }
    if (depth <= 0 && /:\s*$/.test(codeOnly(lines[i], lang, { block: false, tpl: false }))) break;
  }
  let last = i;
  let triple = null;
  for (let j = i + 1; j < lines.length && j < h + MAX_SCAN; j++) {
    const line = lines[j];
    if (triple) {
      last = j;
      triple = scanTriple(line, triple);
      continue;
    }
    if (!line.trim()) continue;
    if (indentOf(line) <= base) break;
    last = j;
    triple = scanTriple(line, null);
  }
  return last;
}

/** The line of the `end` that closes a Ruby block at the header's indentation. */
function rubyEnd(lines, h) {
  const base = indentOf(lines[h]);
  for (let j = h + 1; j < lines.length && j < h + MAX_SCAN; j++) {
    if (/^\s*end\b/.test(lines[j]) && indentOf(lines[j]) === base) return j;
    if (lines[j].trim() && indentOf(lines[j]) < base) return -1;
  }
  return -1;
}

function header(lines, i, lang) {
  const line = lines[i];
  if (line.length > MAX_LINE) return null;
  // "return foo(", "new Foo(", "else if (": statements, not headers, though they look like "type name(".
  if (NOT_NAMES.has(/^\s*([A-Za-z_]\w*)/.exec(line)?.[1])) return null;
  for (const [pattern, kind, closes] of HEADERS[lang] || []) {
    const m = pattern.exec(line);
    if (!m) continue;
    const name = m[1];
    if (NOT_NAMES.has(name.replace(/^.*::/, ""))) continue;
    if (closes && !lines.slice(i + 1, i + 16).some((l) => closes.test(l))) continue;
    return { name, kind };
  }
  return null;
}

/**
 * The innermost function or class whose lines include `start`..`end` (1-based) of a file, as
 * { name, kind, start, end, label } ("function", "method" or "class"; label is how to show it), or
 * null. `path` picks the language.
 */
export function enclosingFunction(lines, path, start, end = start) {
  const lang = detectLanguage(path);
  if (!HEADERS[lang]) return null;
  if (start > end) [start, end] = [end, start];
  const by = END_BY[lang] || "braces";
  for (let i = Math.min(start, lines.length) - 1; i >= 0 && i >= start - MAX_SCAN; i--) {
    const h = header(lines, i, lang);
    if (!h) continue;
    const last = by === "indent" ? indentEnd(lines, i, lang) : by === "end" ? rubyEnd(lines, i) : braceEnd(lines, i, lang);
    if (last >= end - 1) {
      const label = h.kind === "class" ? `class ${h.name}` : `${h.name}()`;
      return { name: h.name, kind: h.kind, start: i + 1, end: last + 1, label };
    }
    // A function above the lines that ends before them: keep looking further up.
  }
  return null;
}
