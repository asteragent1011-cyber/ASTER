import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { defaultDataDir, legacyDataDirs, migrateLegacyDataDir } from "./data-dir-migrate.mjs";

function home() {
  const dir = mkdtempSync(path.join(tmpdir(), "aster-migrate-"));
  test.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("the default data folder is ~/.aster, and the newest legacy name comes first", () => {
  assert.equal(defaultDataDir("/h"), path.join("/h", ".aster"));
  assert.deepEqual(legacyDataDirs("/h"), [path.join("/h", ".openmausbot"), path.join("/h", ".opengrokbot")]);
});

test("a fresh install moves nothing", () => {
  const h = home();
  assert.equal(migrateLegacyDataDir(defaultDataDir(h), legacyDataDirs(h)), "none");
  assert.equal(existsSync(defaultDataDir(h)), false);
});

test("~/.openmausbot moves to ~/.aster and its old name links there", () => {
  const h = home();
  mkdirSync(path.join(h, ".openmausbot", "bots"), { recursive: true });
  writeFileSync(path.join(h, ".openmausbot", "config.json"), "{}");
  assert.equal(migrateLegacyDataDir(defaultDataDir(h), legacyDataDirs(h)), "moved");
  assert.equal(readFileSync(path.join(h, ".aster", "config.json"), "utf8"), "{}");
  assert.ok(lstatSync(path.join(h, ".openmausbot")).isSymbolicLink());
  assert.equal(readFileSync(path.join(h, ".openmausbot", "config.json"), "utf8"), "{}");
  // the link is not a legacy folder to move again
  assert.equal(migrateLegacyDataDir(defaultDataDir(h), legacyDataDirs(h)), "none");
});

test("an existing ~/.aster wins and the legacy folder is left alone", () => {
  const h = home();
  mkdirSync(path.join(h, ".aster"));
  mkdirSync(path.join(h, ".openmausbot"));
  assert.equal(migrateLegacyDataDir(defaultDataDir(h), legacyDataDirs(h)), "none");
  assert.ok(lstatSync(path.join(h, ".openmausbot")).isDirectory());
});

test("~/.opengrokbot moves with no link left behind", () => {
  const h = home();
  mkdirSync(path.join(h, ".opengrokbot"));
  assert.equal(migrateLegacyDataDir(defaultDataDir(h), legacyDataDirs(h)), "moved");
  assert.equal(existsSync(path.join(h, ".opengrokbot")), false);
  assert.equal(existsSync(path.join(h, ".openmausbot")), false);
});

test("a failed rename leaves the legacy data untouched", () => {
  const h = home();
  mkdirSync(path.join(h, ".openmausbot"));
  const result = migrateLegacyDataDir(defaultDataDir(h), legacyDataDirs(h), { fs: { renameSync: () => { throw Object.assign(new Error("x"), { code: "EXDEV" }); } } });
  assert.equal(result, "failed");
  assert.ok(lstatSync(path.join(h, ".openmausbot")).isDirectory());
});

test("Windows links with a junction", () => {
  const calls = [];
  const result = migrateLegacyDataDir("C:\\u\\.aster", ["C:\\u\\.openmausbot"], {
    platform: "win32",
    fs: { existsSync: () => false, isRealDirectory: () => true, renameSync: () => {}, symlinkSync: (...args) => calls.push(args) },
  });
  assert.equal(result, "moved");
  assert.deepEqual(calls, [["C:\\u\\.aster", "C:\\u\\.openmausbot", "junction"]]);
});
