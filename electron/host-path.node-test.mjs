import assert from "node:assert/strict";
import test from "node:test";

import { withHostBinDirs } from "./host-path.mjs";

test("a Finder-launched app finds ~/.local/bin and Homebrew CLIs", () => {
  assert.equal(withHostBinDirs("/usr/bin:/bin", "/Users/me", "darwin"), "/Users/me/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin");
  // nothing duplicated, existing order kept
  assert.equal(withHostBinDirs("/opt/homebrew/bin:/usr/bin", "/Users/me", "darwin"), "/Users/me/.local/bin:/usr/local/bin:/opt/homebrew/bin:/usr/bin");
  assert.equal(withHostBinDirs(undefined, "/home/me", "linux"), "/home/me/.local/bin:/usr/local/bin");
  assert.equal(withHostBinDirs("C:\\Windows", "C:\\Users\\me", "win32"), "C:\\Windows");
});
