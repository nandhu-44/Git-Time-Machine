import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { stage, ROOT, VSCE } from "../vscode/build-vsix.mjs";

const rootPkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));

test("stage() copies the extension and src/, with the root version stamped in", async () => {
  const { dir, version } = stage();
  try {
    assert.equal(version, rootPkg.version);
    const manifest = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8"));
    assert.equal(manifest.version, rootPkg.version);
    assert.equal(manifest.name, "git-tm");
    assert.equal(manifest.publisher, "nandhu-44");
    assert.equal(manifest.main, "./extension.cjs");
    for (const f of ["extension.cjs", "webview-html.cjs", "line-map.cjs", "webview-bridge.js", "icon.png", "activity-icon.svg", "README.md", "LICENSE", "src/index.js", "src/server.js", "src/public/index.html", "src/public/js/main.js"]) {
      assert.ok(existsSync(path.join(dir, f)), f);
    }
    for (const f of ["build-vsix.mjs", "src/cli.js", "src/listen-again.js", "src/types", "test"]) {
      assert.ok(!existsSync(path.join(dir, f)), `${f} is left out`);
    }
    // Without a root "type": "module", the staged src/ needs its own marker to load as ESM.
    assert.deepEqual(JSON.parse(readFileSync(path.join(dir, "src", "package.json"), "utf8")), { type: "module" });
    const api = await import(pathToFileURL(path.join(dir, "src", "index.js")).href);
    assert.equal(typeof api.createApiHandler, "function");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("stage() refuses versions the Marketplace can't take", () => {
  const fake = mkdtempSync(path.join(os.tmpdir(), "git-tm-vsix-root-"));
  try {
    for (const d of ["vscode", "src"]) cpSync(path.join(ROOT, d), path.join(fake, d), { recursive: true });
    cpSync(path.join(ROOT, "LICENSE"), path.join(fake, "LICENSE"));
    writeFileSync(path.join(fake, "package.json"), JSON.stringify({ ...rootPkg, version: "2.1.0-beta.1" }));
    assert.throws(() => stage({ root: fake }), /must be x\.y\.z/);
  } finally {
    rmSync(fake, { recursive: true, force: true });
  }
});

test("vsce is pinned to an exact version", () => {
  assert.match(VSCE, /^@vscode\/vsce@\d+\.\d+\.\d+$/);
});
