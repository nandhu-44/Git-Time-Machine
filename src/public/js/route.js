// Hash routes look like "#/<view>/<part>/<part>?key=value". Links encode each part once with
// encodeURIComponent, so each part is decoded exactly once, by whoever reads it. (Decoding the whole
// hash first as well turned "%25" in a file or branch name into a "%" that then failed to decode.)

/** The view, its still-encoded path parts, and its query parameters. */
export function splitHash(hash) {
  const h = String(hash ?? "").replace(/^#/, "");
  const q = h.indexOf("?");
  const [, view = "", ...rest] = (q === -1 ? h : h.slice(0, q)).split("/");
  return { view, rest, params: new URLSearchParams(q === -1 ? "" : h.slice(q + 1)) };
}

/** decodeURIComponent that keeps a malformed escape as it is instead of throwing. */
export function decodePart(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
