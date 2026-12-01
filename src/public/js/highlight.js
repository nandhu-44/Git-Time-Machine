// Lightweight, zero-dependency syntax highlighter for diffs and the file viewer.

import { html, raw } from "./ui.js";

export const MAX_LINE_LENGTH = 1000;

// ------------------------------------------------------------------ language detection

const EXT_MAP = {
  js: "js", mjs: "js", cjs: "js", jsx: "js",
  ts: "js", mts: "js", cts: "js", tsx: "js",
  py: "py", pyw: "py", pyi: "py",
  go: "go",
  rs: "rs",
  c: "c", h: "c", cpp: "c", cc: "c", cxx: "c", hpp: "c", hh: "c", hxx: "c",
  java: "java", cs: "java", kt: "java", kts: "java", swift: "java", php: "java",
  rb: "rb",
  sh: "sh", bash: "sh", zsh: "sh", fish: "sh", env: "sh",
  html: "html", htm: "html", xml: "html", svg: "html", vue: "html", svelte: "html",
  css: "css", scss: "css", sass: "css", less: "css",
  json: "json", jsonc: "json", webmanifest: "json",
  yml: "yaml", yaml: "yaml", toml: "yaml", ini: "yaml", cfg: "yaml",
  sql: "sql",
  md: "md", mdx: "md", markdown: "md",
};

const NAME_MAP = {
  dockerfile: "dockerfile",
  makefile: "sh",
  gnumakefile: "sh",
  gemfile: "rb",
  rakefile: "rb",
  ".bashrc": "sh",
  ".bash_profile": "sh",
  ".zshrc": "sh",
  ".profile": "sh",
  ".env": "sh",
};

export function detectLanguage(path) {
  if (!path) return null;
  const base = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  if (NAME_MAP[base]) return NAME_MAP[base];
  if (base.startsWith("dockerfile.")) return "dockerfile";
  if (base.startsWith(".env.")) return "sh";
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return null;
  return EXT_MAP[base.slice(dot + 1)] || null;
}

// ------------------------------------------------------------------ grammar definitions

const NUM = /\b(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|\d[\d_]*(?:\.[\d_]+)?(?:[eE][+-]?\d+)?n?)\b/;
const DQ = /"(?:\\.|[^"\\\n])*"/;
const SQ = /'(?:\\.|[^'\\\n])*'/;
const BQ = /`(?:\\.|[^`\\\n])*`/;

function words(list) {
  return new RegExp(`\\b(?:${list.split(" ").join("|")})\\b`);
}

function makeScanner({ rules, flags = "g" }) {
  const re = new RegExp(rules.map(([r]) => `(${r.source})`).join("|"), flags);
  return (line, tokens) => {
    let last = 0;
    let nextState = null;
    re.lastIndex = 0;
    for (const m of line.matchAll(re)) {
      if (m.index > last) tokens.push([null, line.slice(last, m.index)]);
      const text = m[0];
      last = m.index + text.length;
      for (let i = 0; i < rules.length; i++) {
        if (m[i + 1] !== undefined) {
          const [, type, openState] = rules[i];
          tokens.push([type, text]);
          if (openState) nextState = openState;
          break;
        }
      }
    }
    if (last < line.length) tokens.push([null, line.slice(last)]);
    return nextState;
  };
}

const C_BLOCK_CLOSED = /\/\*[^]*?\*\//;
const C_BLOCK_OPEN = /\/\*[^\n]*/;
const C_BLOCK_STATE = { end: "*/", type: "comment" };
const SLASH_COMMENT = /\/\/[^\n]*/;
const HASH_COMMENT = /#[^\n]*/;
const FN_CALL = /\b[A-Za-z_$][\w$]*(?=\s*\()/;

const SCANNERS = {
  js: makeScanner({
    rules: [
      [SLASH_COMMENT, "comment"],
      [C_BLOCK_CLOSED, "comment"],
      [C_BLOCK_OPEN, "comment", C_BLOCK_STATE],
      [DQ, "string"],
      [SQ, "string"],
      [BQ, "string"],
      [
        words(
          "import from export default const let var function return if else for of in while do switch case break continue try catch finally throw new class extends super this async await yield typeof instanceof void delete static get set true false null undefined as type interface enum implements readonly private public protected abstract declare namespace keyof infer satisfies",
        ),
        "keyword",
      ],
      [words("string number boolean any unknown never object symbol bigint Promise Array Map Set Record Partial Required"), "type"],
      [NUM, "number"],
      [FN_CALL, "function"],
    ],
  }),

  py: makeScanner({
    rules: [
      [HASH_COMMENT, "comment"],
      [/[rRfFbBuU]{0,2}"""(?:\\.|[^\\])*?"""/, "string"],
      [/[rRfFbBuU]{0,2}"""[^\n]*/, "string", { end: '"""', type: "string" }],
      [/[rRfFbBuU]{0,2}'''(?:\\.|[^\\])*?'''/, "string"],
      [/[rRfFbBuU]{0,2}'''[^\n]*/, "string", { end: "'''", type: "string" }],
      [/[rRfFbBuU]{0,2}"(?:\\.|[^"\\\n])*"/, "string"],
      [/[rRfFbBuU]{0,2}'(?:\\.|[^'\\\n])*'/, "string"],
      [/@[A-Za-z_][\w.]*/, "function"],
      [
        words(
          "and as assert async await break class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return True try while with yield match case self",
        ),
        "keyword",
      ],
      [words("int float str bool list dict set tuple bytes object Exception"), "type"],
      [NUM, "number"],
      [FN_CALL, "function"],
    ],
  }),

  go: makeScanner({
    rules: [
      [SLASH_COMMENT, "comment"],
      [C_BLOCK_CLOSED, "comment"],
      [C_BLOCK_OPEN, "comment", C_BLOCK_STATE],
      [DQ, "string"],
      [BQ, "string"],
      [/'(?:\\.|[^'\\\n])'/, "string"],
      [
        words(
          "break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var true false nil iota",
        ),
        "keyword",
      ],
      [
        words(
          "string bool int int8 int16 int32 int64 uint uint8 uint16 uint32 uint64 uintptr byte rune float32 float64 complex64 complex128 error any",
        ),
        "type",
      ],
      [NUM, "number"],
      [FN_CALL, "function"],
    ],
  }),

  rs: makeScanner({
    rules: [
      [SLASH_COMMENT, "comment"],
      [C_BLOCK_CLOSED, "comment"],
      [C_BLOCK_OPEN, "comment", C_BLOCK_STATE],
      [DQ, "string"],
      [/'(?:\\.|[^'\\\n])'/, "string"],
      [
        words(
          "as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while",
        ),
        "keyword",
      ],
      [
        words("bool char str i8 i16 i32 i64 i128 isize u8 u16 u32 u64 u128 usize f32 f64 Option Result Vec String Box Some None Ok Err"),
        "type",
      ],
      [/\b[A-Za-z_]\w*!/, "function"],
      [NUM, "number"],
      [FN_CALL, "function"],
    ],
  }),

  c: makeScanner({
    rules: [
      [SLASH_COMMENT, "comment"],
      [C_BLOCK_CLOSED, "comment"],
      [C_BLOCK_OPEN, "comment", C_BLOCK_STATE],
      [/^\s*#\s*[a-z]+/, "keyword"],
      [DQ, "string"],
      [/'(?:\\.|[^'\\\n])'/, "string"],
      [
        words(
          "auto break case const continue default do else enum extern for goto if inline register restrict return sizeof static struct switch typedef union volatile while class namespace template typename virtual override final public private protected new delete try catch throw using constexpr nullptr true false NULL",
        ),
        "keyword",
      ],
      [words("void char short int long float double signed unsigned bool size_t ssize_t uint8_t uint16_t uint32_t uint64_t int8_t int16_t int32_t int64_t std string vector"), "type"],
      [NUM, "number"],
      [FN_CALL, "function"],
    ],
  }),

  java: makeScanner({
    rules: [
      [SLASH_COMMENT, "comment"],
      [C_BLOCK_CLOSED, "comment"],
      [C_BLOCK_OPEN, "comment", C_BLOCK_STATE],
      [DQ, "string"],
      [SQ, "string"],
      [/@[A-Za-z_]\w*/, "function"],
      [
        words(
          "abstract assert break case catch class const continue default do else enum extends final finally for if implements import instanceof interface native new package private protected public return static super switch synchronized this throw throws transient try void volatile while true false null var val fun when object sealed data async await using namespace struct readonly override virtual internal record func let guard defer echo function",
        ),
        "keyword",
      ],
      [words("boolean byte char double float int long short String Object List Map Set Int Bool Float Double"), "type"],
      [NUM, "number"],
      [FN_CALL, "function"],
    ],
  }),

  rb: makeScanner({
    rules: [
      [HASH_COMMENT, "comment"],
      [DQ, "string"],
      [SQ, "string"],
      [/:[A-Za-z_]\w*[!?]?/, "attr"],
      [
        words(
          "alias and begin break case class def defined? do else elsif end ensure false for if in module next nil not or redo rescue retry return self super then true undef unless until when while yield require require_relative include extend attr_reader attr_writer attr_accessor",
        ),
        "keyword",
      ],
      [NUM, "number"],
      [FN_CALL, "function"],
    ],
  }),

  sh: makeScanner({
    rules: [
      [HASH_COMMENT, "comment"],
      [DQ, "string"],
      [SQ, "string"],
      [/\$\{[^}\n]+\}|\$[A-Za-z_]\w*|\$[@*#?$!0-9]/, "attr"],
      [/(?<=\s)--?[A-Za-z0-9][\w-]*/, "number"],
      [
        words(
          "if then else elif fi for in do done while until case esac function return exit export local readonly unset set shift source eval exec true false",
        ),
        "keyword",
      ],
      [NUM, "number"],
    ],
  }),

  dockerfile: makeScanner({
    rules: [
      [HASH_COMMENT, "comment"],
      [DQ, "string"],
      [SQ, "string"],
      [/\$\{[^}\n]+\}|\$[A-Za-z_]\w*/, "attr"],
      [
        /^\s*(?:FROM|RUN|CMD|LABEL|EXPOSE|ENV|ADD|COPY|ENTRYPOINT|VOLUME|USER|WORKDIR|ARG|ONBUILD|STOPSIGNAL|HEALTHCHECK|SHELL)\b/i,
        "keyword",
      ],
      [/\bAS\b/i, "keyword"],
      [/(?<=\s)--?[A-Za-z0-9][\w-]*/, "number"],
    ],
  }),

  css: makeScanner({
    rules: [
      [C_BLOCK_CLOSED, "comment"],
      [C_BLOCK_OPEN, "comment", C_BLOCK_STATE],
      [SLASH_COMMENT, "comment"],
      [DQ, "string"],
      [SQ, "string"],
      [/@[a-zA-Z-]+/, "keyword"],
      [/--[A-Za-z0-9_-]+/, "attr"],
      [/#[0-9a-fA-F]{3,8}\b/, "number"],
      [/\b\d+(?:\.\d+)?(?:px|rem|em|vh|vw|vmin|vmax|ch|ex|cm|mm|in|pt|pc|deg|rad|turn|s|ms|fr|%)\b/, "number"],
      [NUM, "number"],
      [/\b[A-Za-z-]+(?=\s*:)/, "attr"],
      [/\b[A-Za-z-]+(?=\()/, "function"],
    ],
  }),

  json: makeScanner({
    rules: [
      [SLASH_COMMENT, "comment"],
      [C_BLOCK_CLOSED, "comment"],
      [C_BLOCK_OPEN, "comment", C_BLOCK_STATE],
      [/"(?:\\.|[^"\\\n])*"(?=\s*:)/, "attr"],
      [DQ, "string"],
      [/\b(?:true|false|null)\b/, "keyword"],
      [/-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b/, "number"],
    ],
  }),

  yaml: makeScanner({
    rules: [
      [/(?:^|(?<=\s))#[^\n]*/, "comment"],
      [/^\s*\[[^\]\n]+\]/, "tag"],
      [/^\s*(?:-\s+)?[A-Za-z0-9_.-]+(?=\s*[:=])/, "attr"],
      [DQ, "string"],
      [SQ, "string"],
      [/\b(?:true|false|null|yes|no|on|off)\b/i, "keyword"],
      [NUM, "number"],
    ],
  }),

  sql: makeScanner({
    rules: [
      [/--[^\n]*/, "comment"],
      [C_BLOCK_CLOSED, "comment"],
      [C_BLOCK_OPEN, "comment", C_BLOCK_STATE],
      [SQ, "string"],
      [DQ, "string"],
      [
        words(
          "SELECT FROM WHERE INSERT INTO VALUES UPDATE SET DELETE CREATE ALTER DROP TABLE INDEX VIEW JOIN LEFT RIGHT INNER OUTER FULL CROSS ON AS AND OR NOT IN IS NULL TRUE FALSE ORDER BY GROUP HAVING LIMIT OFFSET DISTINCT UNION ALL CASE WHEN THEN ELSE END PRIMARY KEY FOREIGN REFERENCES DEFAULT CONSTRAINT BEGIN COMMIT ROLLBACK WITH RECURSIVE EXISTS BETWEEN LIKE ILIKE ASC DESC",
        ),
        "keyword",
      ],
      [NUM, "number"],
      [FN_CALL, "function"],
    ],
    flags: "gi",
  }),

  html: scanHtml,
  md: scanMarkdown,
};

function scanHtml(line, tokens) {
  const re = /(<!--[^]*?-->)|(<!--[^\n]*)|(<!DOCTYPE[^>]*>)|(<\/?)([A-Za-z][\w:-]*)([^>]*?)(\/?>)/gi;
  let last = 0;
  let nextState = null;
  for (const m of line.matchAll(re)) {
    if (m.index > last) tokens.push([null, line.slice(last, m.index)]);
    last = m.index + m[0].length;
    if (m[1]) {
      tokens.push(["comment", m[1]]);
    } else if (m[2]) {
      tokens.push(["comment", m[2]]);
      nextState = { end: "-->", type: "comment" };
    } else if (m[3]) {
      tokens.push(["comment", m[3]]);
    } else {
      tokens.push([null, m[4]]);
      tokens.push(["tag", m[5]]);
      if (m[6]) scanHtmlAttrs(m[6], tokens);
      tokens.push([null, m[7]]);
    }
  }
  if (last < line.length) tokens.push([null, line.slice(last)]);
  return nextState;
}

function scanHtmlAttrs(src, tokens) {
  const re = /("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|([A-Za-z_:@][\w:.-]*)(?=\s*=|\s|$)/g;
  let last = 0;
  for (const m of src.matchAll(re)) {
    if (m.index > last) tokens.push([null, src.slice(last, m.index)]);
    last = m.index + m[0].length;
    tokens.push([m[1] ? "string" : "attr", m[0]]);
  }
  if (last < src.length) tokens.push([null, src.slice(last)]);
}

function scanMarkdown(line, tokens) {
  if (/^\s*```/.test(line)) {
    tokens.push(["comment", line]);
    return { end: "```", type: "string", fence: true };
  }
  if (/^\s*#{1,6}\s/.test(line)) {
    tokens.push(["keyword", line]);
    return null;
  }
  if (/^\s*>/.test(line)) {
    tokens.push(["comment", line]);
    return null;
  }
  const re = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\[[^\]\n]+\]\([^)\n]+\))/g;
  let last = 0;
  for (const m of line.matchAll(re)) {
    if (m.index > last) tokens.push([null, line.slice(last, m.index)]);
    last = m.index + m[0].length;
    tokens.push([m[1] ? "string" : m[2] ? "keyword" : "function", m[0]]);
  }
  if (last < line.length) tokens.push([null, line.slice(last)]);
  return null;
}

// ------------------------------------------------------------------ tokenizer + renderer

/**
 * Tokenize a single line for a detected language, carrying optional multi-line state.
 * Returns { tokens: Array<[type | null, text]>, state }.
 */
export function tokenizeLine(line, lang, state = null) {
  if (!line || !lang || line.length > MAX_LINE_LENGTH) {
    return { tokens: line ? [[null, line]] : [], state };
  }
  const scanner = SCANNERS[lang];
  if (!scanner) return { tokens: [[null, line]], state: null };

  const tokens = [];
  let rest = line;
  let curState = state;

  if (curState) {
    if (curState.fence) {
      if (/^\s*```/.test(rest)) {
        tokens.push(["comment", rest]);
        return { tokens, state: null };
      }
      tokens.push([curState.type, rest]);
      return { tokens, state: curState };
    }
    const endIdx = rest.indexOf(curState.end);
    if (endIdx === -1) {
      tokens.push([curState.type, rest]);
      return { tokens, state: curState };
    }
    const cut = endIdx + curState.end.length;
    tokens.push([curState.type, rest.slice(0, cut)]);
    rest = rest.slice(cut);
    curState = null;
  }

  const nextState = rest ? scanner(rest, tokens) : null;
  return { tokens, state: nextState };
}

function renderTokens(tokens) {
  let out = "";
  for (const [type, text] of tokens) {
    out += type ? String(html`<span class="tok-${type}">${text}</span>`) : String(html`${text}`);
  }
  return out;
}

/**
 * Highlight a single line into escaped HTML, optionally wrapping a character range
 * [mark.start, mark.end) in <mark class="${mark.cls}"> for word-level diffs.
 */
export function highlightLine(line, lang, state = null, mark = null) {
  const { tokens, state: nextState } = tokenizeLine(line, lang, state);
  if (!mark || mark.start >= mark.end) {
    return { html: renderTokens(tokens), state: nextState };
  }

  const before = [];
  const inside = [];
  const after = [];
  let pos = 0;

  for (const [type, text] of tokens) {
    const end = pos + text.length;
    if (end <= mark.start) {
      before.push([type, text]);
    } else if (pos >= mark.end) {
      after.push([type, text]);
    } else {
      if (pos < mark.start) before.push([type, text.slice(0, mark.start - pos)]);
      const a = Math.max(0, mark.start - pos);
      const b = Math.min(text.length, mark.end - pos);
      if (b > a) inside.push([type, text.slice(a, b)]);
      if (end > mark.end) after.push([type, text.slice(mark.end - pos)]);
    }
    pos = end;
  }

  const rendered = String(
    html`${raw(renderTokens(before))}<mark class="${mark.cls}">${raw(renderTokens(inside))}</mark>${raw(renderTokens(after))}`,
  );
  return { html: rendered, state: nextState };
}
