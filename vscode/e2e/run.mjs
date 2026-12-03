#!/usr/bin/env node
// Runs the extension inside a real VS Code against a throwaway repository.
// VS Code is downloaded by @vscode/test-electron, which CI installs without adding it to package.json:
//   npm install --no-save @vscode/test-electron@3.1.0
//   xvfb-run -a node vscode/e2e/run.mjs        (Linux; macOS and Windows don't need xvfb-run)
// Lives in e2e/ rather than test/ so `node --test` doesn't pick it up.

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { runTests } = require("@vscode/test-electron");

const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), "git-tm-e2e-")));
const repo = path.join(dir, "repo");
mkdirSync(repo);
const env = {
  ...process.env,
  GIT_CONFIG_GLOBAL: path.join(dir, ".no-global"),
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Ada Lovelace",
  GIT_AUTHOR_EMAIL: "ada@example.com",
  GIT_COMMITTER_NAME: "Ada Lovelace",
  GIT_COMMITTER_EMAIL: "ada@example.com",
};
const git = (...args) => execFileSync("git", args, { cwd: repo, env, stdio: "ignore" });
git("init", "-q", "-b", "main");
writeFileSync(path.join(repo, "a.txt"), "one\n");
git("add", "-A");
git("commit", "-q", "-m", "First");
writeFileSync(path.join(repo, "a.txt"), "one\ntwo\n");
git("commit", "-q", "-a", "-m", "Second");

// A second repository outside the workspace: the diff provider must refuse to read it.
const other = path.join(dir, "other");
mkdirSync(other);
execFileSync("git", ["init", "-q", "-b", "main"], { cwd: other, env, stdio: "ignore" });
writeFileSync(path.join(other, "secret.txt"), "not yours\n");
execFileSync("git", ["add", "-A"], { cwd: other, env, stdio: "ignore" });
execFileSync("git", ["commit", "-q", "-m", "Other"], { cwd: other, env, stdio: "ignore" });

let code = 0;
try {
  await runTests({
    extensionDevelopmentPath: path.join(here, ".."),
    extensionTestsPath: path.join(here, "suite.cjs"),
    extensionTestsEnv: { GIT_TM_E2E_REPO: repo, GIT_TM_E2E_OTHER: other },
    launchArgs: [
      repo,
      "--disable-extensions",
      "--disable-workspace-trust",
      "--skip-welcome",
      "--skip-release-notes",
      `--user-data-dir=${path.join(dir, "user")}`,
      // Ubuntu runners restrict the user namespaces Electron's sandbox needs.
      ...(process.env.CI ? ["--no-sandbox", "--disable-gpu"] : []),
    ],
  });
} catch (err) {
  console.error(err?.message || err);
  code = 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
process.exit(code);
