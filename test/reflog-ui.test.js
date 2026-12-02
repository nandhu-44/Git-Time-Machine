import { test } from "node:test";
import assert from "node:assert/strict";
import { rescueCommands } from "../src/public/js/reflog.js";

test("rescue commands use the full hash, so they stay unambiguous in big repositories", () => {
  const hash = "0123456789abcdef0123456789abcdef01234567";
  const cmds = rescueCommands(hash).map((c) => c.cmd);
  assert.deepEqual(cmds, [`git branch rescue-0123456 ${hash}`, `git cherry-pick ${hash}`, `git checkout ${hash}`]);
});
