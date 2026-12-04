#!/usr/bin/env node
// Builds git-tm-<version>.vsix from vscode/ and src/, with the version taken from the root package.json.
// Node stdlib only; packaging itself is done by a pinned @vscode/vsce run through npx.
//   node vscode/build-vsix.mjs            build the .vsix in the repository root
//   node vscode/build-vsix.mjs --stage    only stage the files and print the folder

import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const VSCE = "@vscode/vsce@4.1.1";
const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, "..");

// Files from vscode/ that go into the extension.
const EXTENSION_FILES = ["extension.cjs", "webview-html.cjs", "line-map.cjs", "webview-bridge.js", "README.md", "icon.png", "activity-icon.svg", "media", ".vscodeignore"];
// Parts of src/ the extension never loads.
const SKIP_SRC = new Set(["cli.js", "listen-again.js", "types"]);

/** Copy everything the extension needs into a fresh folder. Returns { dir, version }. */
export function stage({ root = ROOT, out } = {}) {
  const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
  const version = pkg.version;
  // The Marketplace only takes plain major.minor.patch versions.
  if (!/^\d+\.\d+\.\d+$/.test(String(version))) throw new Error(`The root package.json version must be x.y.z for a VS Code release, got "${version}"`);

  const dir = out ?? mkdtempSync(path.join(os.tmpdir(), "git-tm-vsix-"));
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });

  const ext = path.join(root, "vscode");
  for (const f of EXTENSION_FILES) cpSync(path.join(ext, f), path.join(dir, f), { recursive: true });
  const manifest = JSON.parse(readFileSync(path.join(ext, "package.json"), "utf8"));
  manifest.version = version;
  writeFileSync(path.join(dir, "package.json"), JSON.stringify(manifest, null, 2) + "\n");

  cpSync(path.join(root, "src"), path.join(dir, "src"), {
    recursive: true,
    filter: (from) => !SKIP_SRC.has(path.relative(path.join(root, "src"), from).split(path.sep)[0]),
  });
  // src/ is ESM; in this repository the root package.json says so, in the extension this does.
  writeFileSync(path.join(dir, "src", "package.json"), JSON.stringify({ type: "module" }) + "\n");
  cpSync(path.join(root, "LICENSE"), path.join(dir, "LICENSE"));
  return { dir, version };
}

/** Stage, then package with vsce. Returns the path of the .vsix. */
export function build({ root = ROOT } = {}) {
  const { dir, version } = stage({ root });
  const file = path.join(root, `git-tm-${version}.vsix`);
  try {
    const res = spawnSync("npx", ["--yes", VSCE, "package", "--no-dependencies", "--out", file], {
      cwd: dir,
      stdio: "inherit",
      shell: process.platform === "win32",
    });
    if (res.status !== 0) throw new Error(`vsce package failed (exit ${res.status ?? res.signal})`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return file;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.includes("--stage")) console.log(stage().dir);
    else console.log(`Built ${path.relative(process.cwd(), build()) || "."}`);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
