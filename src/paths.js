// Comparing file system paths that may be spelled differently but name the same folder:
// symlinks (macOS /tmp is /private/tmp) and Windows drive-letter or name casing (c:\ vs C:\).
// Internal: not part of the package's public exports.

import { realpath } from "node:fs/promises";
import path from "node:path";

/** The canonical form of a path: symlinks resolved when the path exists, otherwise just resolved. */
export async function canonicalPath(p) {
  try {
    return await realpath(p);
  } catch {
    return path.resolve(p);
  }
}

/** Whether two canonical paths are the same. Windows file systems ignore case. */
export function samePath(a, b, platform = process.platform) {
  const norm = (p) => (platform === "win32" ? path.win32.normalize(p).toLowerCase() : p);
  return norm(a) === norm(b);
}
