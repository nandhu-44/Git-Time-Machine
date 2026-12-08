// Search box syntax: free text searches messages; author:, path:, file: and code: (or s:) filter.
// file: is path: that follows renames (the History buttons and VS Code's File History use it).

/** Parse a search string into a filter: { message, author, path, follow, code }. */
export function parseQuery(q) {
  const f = {};
  const rest = [];
  for (const m of String(q).matchAll(/(\w+):("[^"]*"|\S+)|("[^"]*"|\S+)/g)) {
    if (m[1]) {
      const key = m[1].toLowerCase();
      const val = m[2].replace(/^"|"$/g, "");
      if (key === "author") f.author = val;
      else if (key === "path") f.path = val;
      else if (key === "file") {
        f.path = val;
        f.follow = true;
      } else if (key === "code" || key === "s") f.code = val;
      else rest.push(m[0]);
    } else {
      rest.push(m[3].replace(/^"|"$/g, ""));
    }
  }
  if (rest.length) f.message = rest.join(" ");
  return f;
}

/** The search string for a filter; the inverse of parseQuery(). */
export function filterToQuery(f) {
  const quote = (v) => (/\s/.test(v) ? `"${v}"` : v);
  const parts = [];
  if (f.author) parts.push(`author:${quote(f.author)}`);
  if (f.path) parts.push(`${f.follow ? "file" : "path"}:${quote(f.path)}`);
  if (f.code) parts.push(`code:${quote(f.code)}`);
  if (f.message) parts.push(f.message);
  return parts.join(" ");
}

/**
 * What a search in the time travel picker asks for: a commit id (abbreviated or full), or the same
 * filters as the search box (text, author:, path:, file:, code:). `refs` says whether to list matching
 * branches and tags too: not for author, path or code filters, which only commits can match.
 */
export function pickerSearch(q) {
  const s = String(q ?? "").trim();
  if (/^[0-9a-f]{4,64}$/i.test(s)) return { hash: s.toLowerCase(), filter: {}, refs: true, text: s };
  const filter = parseQuery(s);
  return { hash: null, filter, refs: !(filter.author || filter.path || filter.code), text: filter.message || "" };
}
