import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import {
  activeProfileDataDir,
  createProfile,
  findProfileByEmail,
  normalizeProfileEmail,
  createUnlockLimiter,
  DEFAULT_PROFILE_ID,
  ensureProfiles,
  hashPasscode,
  needsLaunchPicker,
  profileDir,
  publicProfiles,
  readRegistry,
  removeProfile,
  setActiveProfile,
  updateProfile,
  verifyPasscode,
} from "./profiles.mjs";

function root() {
  const dir = mkdtempSync(path.join(tmpdir(), "aster-profiles-"));
  test.after(() => rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, ".aster");
}

test("a flat ~/.aster becomes the default profile with every bot and chat intact", () => {
  const r = root();
  mkdirSync(path.join(r, "workspaces", "koda"), { recursive: true });
  mkdirSync(path.join(r, "memory-journal"), { recursive: true });
  mkdirSync(path.join(r, ".aster-server-child"), { recursive: true });
  writeFileSync(path.join(r, "aster-server.lease"), "lease");
  writeFileSync(path.join(r, "supabase.json"), "{}");
  writeFileSync(path.join(r, "messages.db"), "sqlite bytes");
  writeFileSync(path.join(r, "groups.json"), "[]");
  writeFileSync(path.join(r, "bots.json"), JSON.stringify([{
    id: "koda",
    cwd: path.join(r, "workspaces", "koda"),
    legacyCwd: path.join(path.dirname(r), ".openmausbot", "task-workspaces", "x"),
    elsewhere: "/Users/someone/project",
  }]));
  writeFileSync(path.join(r, "workspaces", "koda", "notes.md"), "hello");

  assert.equal(ensureProfiles(r, { aliases: [path.join(path.dirname(r), ".openmausbot")], now: () => "t0" }), "migrated");

  const target = profileDir(r, DEFAULT_PROFILE_ID);
  assert.equal(readFileSync(path.join(target, "messages.db"), "utf8"), "sqlite bytes");
  assert.equal(readFileSync(path.join(target, "workspaces", "koda", "notes.md"), "utf8"), "hello");
  assert.ok(existsSync(path.join(target, "memory-journal")));
  // the root keeps only the registry, the profiles folder and the lease
  assert.deepEqual(readdirSync(r).sort(), [".aster-server-child", "aster-server.lease", "profiles", "profiles.json", "supabase.json"]);
  const [bot] = JSON.parse(readFileSync(path.join(target, "bots.json"), "utf8"));
  assert.equal(bot.cwd, path.join(target, "workspaces", "koda"));
  assert.equal(bot.legacyCwd, path.join(target, "task-workspaces", "x"));
  assert.equal(bot.elsewhere, "/Users/someone/project");

  const registry = readRegistry(r);
  assert.equal(registry.activeProfileId, DEFAULT_PROFILE_ID);
  assert.equal(registry.legacyRootProfileId, DEFAULT_PROFILE_ID);
  assert.deepEqual(activeProfileDataDir(r), { id: DEFAULT_PROFILE_ID, dir: target, migratedRoot: true });
  // repeating is a no-op and never re-prefixes moved paths
  assert.equal(ensureProfiles(r), "none");
  assert.equal(JSON.parse(readFileSync(path.join(target, "bots.json"), "utf8"))[0].cwd, path.join(target, "workspaces", "koda"));
});

test("a half-finished move resumes without nesting already-moved paths", () => {
  const r = root();
  const target = profileDir(r, DEFAULT_PROFILE_ID);
  mkdirSync(target, { recursive: true });
  writeFileSync(path.join(target, "bots.json"), JSON.stringify({ cwd: path.join(target, "workspaces", "a") }));
  writeFileSync(path.join(r, "config.json"), JSON.stringify({ folder: path.join(r, "workspaces", "b") }));
  assert.equal(ensureProfiles(r), "migrated");
  assert.equal(JSON.parse(readFileSync(path.join(target, "bots.json"), "utf8")).cwd, path.join(target, "workspaces", "a"));
  assert.equal(JSON.parse(readFileSync(path.join(target, "config.json"), "utf8")).folder, path.join(target, "workspaces", "b"));
});

test("a fresh machine gets one empty default profile", () => {
  const r = root();
  assert.equal(ensureProfiles(r), "created");
  assert.equal(readRegistry(r).legacyRootProfileId, undefined);
  assert.equal(activeProfileDataDir(r).migratedRoot, false);
});

test("no registry and a broken registry both leave the flat folder to the caller", () => {
  const r = root();
  assert.equal(activeProfileDataDir(r), null);
  mkdirSync(r, { recursive: true });
  writeFileSync(path.join(r, "profiles.json"), "{not json");
  assert.equal(activeProfileDataDir(r), null);
  assert.throws(() => readRegistry(r));
  assert.throws(() => ensureProfiles(r), "a broken registry must never trigger a second migration");
});

test("profiles get their own folders; the active one and the last one cannot be removed", () => {
  const r = root();
  ensureProfiles(r);
  const sam = createProfile(r, { name: "  Sam  ", avatar: "nova" });
  assert.match(sam.id, /^p-[0-9a-f]{10}$/);
  assert.equal(sam.name, "Sam");
  assert.ok(existsSync(profileDir(r, sam.id)));
  assert.notEqual(profileDir(r, sam.id), profileDir(r, DEFAULT_PROFILE_ID));
  assert.equal(needsLaunchPicker(readRegistry(r)), true);

  assert.throws(() => removeProfile(r, DEFAULT_PROFILE_ID), /Switch to another profile/);
  setActiveProfile(r, sam.id);
  assert.equal(activeProfileDataDir(r).dir, profileDir(r, sam.id));
  assert.equal(removeProfile(r, DEFAULT_PROFILE_ID), profileDir(r, DEFAULT_PROFILE_ID));
  assert.throws(() => removeProfile(r, sam.id), /Switch to another profile|last profile/);
  assert.throws(() => profileDir(r, "../escape"), /Invalid profile id/);
});

test("passcodes are stored as scrypt hashes and never reach the renderer", () => {
  const r = root();
  ensureProfiles(r);
  const locked = createProfile(r, { name: "Private", passcode: "1234" });
  const stored = readRegistry(r).profiles.find((p) => p.id === locked.id);
  assert.match(stored.passcodeHash, /^scrypt\$/);
  assert.ok(!stored.passcodeHash.includes("1234"));
  assert.equal(verifyPasscode("1234", stored.passcodeHash), true);
  assert.equal(verifyPasscode("1235", stored.passcodeHash), false);
  assert.equal(verifyPasscode("1234", "scrypt$1$1$1$x$y"), false);
  const shown = publicProfiles(readRegistry(r)).find((p) => p.id === locked.id);
  assert.equal(shown.locked, true);
  assert.equal("passcodeHash" in shown, false);
  assert.throws(() => hashPasscode("12"), /4 to 6 digits/);
  assert.throws(() => hashPasscode("1234567"), /4 to 6 digits/);
  assert.throws(() => hashPasscode("abcd"), /4 to 6 digits/);
  assert.match(hashPasscode("123456"), /^scrypt\$/);

  updateProfile(r, locked.id, { passcode: "" });
  assert.equal(readRegistry(r).profiles.find((p) => p.id === locked.id).passcodeHash, undefined);
});

test("wrong passcodes back off after the free attempts", () => {
  let clock = 0;
  const limiter = createUnlockLimiter({ now: () => clock, freeAttempts: 2 });
  limiter.failed("a");
  limiter.failed("a");
  assert.equal(limiter.retryAfterMs("a"), 0);
  limiter.failed("a");
  assert.equal(limiter.retryAfterMs("a"), 2_000);
  clock = 2_000;
  assert.equal(limiter.retryAfterMs("a"), 0);
  limiter.succeeded("a");
  limiter.failed("a");
  assert.equal(limiter.retryAfterMs("a"), 0);
  assert.equal(limiter.retryAfterMs("b"), 0);
});

test("a legacy link pointing at the old root is rewritten too", () => {
  const r = root();
  mkdirSync(r, { recursive: true });
  const link = path.join(path.dirname(r), ".openmausbot");
  symlinkSync(r, link, "dir");
  writeFileSync(path.join(r, "groups.json"), JSON.stringify([{ folder: path.join(link, "rooms", "r1") }]));
  ensureProfiles(r, { aliases: [link] });
  const target = profileDir(r, DEFAULT_PROFILE_ID);
  assert.equal(JSON.parse(readFileSync(path.join(target, "groups.json"), "utf8"))[0].folder, path.join(target, "rooms", "r1"));
});

test("a profile can carry one sign-in email, normalized and unique across profiles", () => {
  const r = root();
  ensureProfiles(r);
  assert.equal(normalizeProfileEmail("  Sam.Lee@Gmail.COM "), "sam.lee@gmail.com");
  assert.equal(normalizeProfileEmail("not an email"), "");
  const sam = createProfile(r, { name: "Sam", email: "Sam.Lee@Gmail.com" });
  assert.equal(sam.email, "sam.lee@gmail.com");
  assert.equal(findProfileByEmail(readRegistry(r), "SAM.LEE@gmail.com").id, sam.id);
  assert.throws(() => createProfile(r, { name: "Again", email: "sam.lee@gmail.com" }), /already uses that email/);
  assert.throws(() => createProfile(r, { name: "Bad", email: "nope" }), /valid email/);
  assert.throws(() => updateProfile(r, DEFAULT_PROFILE_ID, { email: "sam.lee@gmail.com" }), /already uses that email/);
  updateProfile(r, DEFAULT_PROFILE_ID, { email: "me@gmail.com" });
  assert.equal(publicProfiles(readRegistry(r)).find((p) => p.id === DEFAULT_PROFILE_ID).email, "me@gmail.com");
  // a hand-edited registry with a duplicate email is refused, not guessed at
  const broken = readRegistry(r);
  broken.profiles[1].email = "me@gmail.com";
  writeFileSync(path.join(r, "profiles.json"), JSON.stringify(broken));
  assert.throws(() => readRegistry(r), /not a valid profile registry/);
});
