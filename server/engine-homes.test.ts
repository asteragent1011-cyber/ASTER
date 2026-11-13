import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { engineHome, prepareEngineHomes, shareCredentialFile } from "./engine-homes.ts";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function machine() {
  const home = mkdtempSync(join(tmpdir(), "aster-engine-homes-"));
  roots.push(home);
  const shared = join(home, ".codex");
  mkdirSync(join(shared, "sessions"), { recursive: true });
  writeFileSync(join(shared, "auth.json"), JSON.stringify({ tokens: "shared-login" }));
  writeFileSync(join(shared, "config.toml"), 'model = "gpt-5.6"\n');
  writeFileSync(join(shared, "history.jsonl"), "machine history\n");
  const profile = (id: string) => join(home, ".aster", "profiles", id);
  const prepare = (id: string, env: NodeJS.ProcessEnv = {}) =>
    prepareEngineHomes({ dataDir: profile(id), profileId: id, env, home, shareClaudeLogin: false })!;
  return { home, shared, profile, prepare };
}

describe("per-profile engine homes share the Mac's one login", () => {
  it("gives two profiles separate engine homes that share only the Codex sign-in and settings", () => {
    const m = machine();
    const envA: NodeJS.ProcessEnv = {};
    const envB: NodeJS.ProcessEnv = {};
    const a = m.prepare("default", envA);
    const b = m.prepare("p-sam", envB);

    expect(envA.CLAUDE_CONFIG_DIR).toBe(engineHome(m.profile("default"), "claude"));
    expect(envB.CODEX_HOME).toBe(join(m.profile("p-sam"), "engine-homes", "codex"));
    expect(envA.CLAUDE_CONFIG_DIR).not.toBe(envB.CLAUDE_CONFIG_DIR);
    expect(existsSync(engineHome(m.profile("p-sam"), "kiro"))).toBe(true);

    expect(a.codexAuth).toBe("linked");
    expect(b.codexAuth).toBe("linked");
    for (const codex of [a.codex, b.codex]) {
      expect(readlinkSync(join(codex, "auth.json"))).toBe(join(m.shared, "auth.json"));
      expect(readlinkSync(join(codex, "config.toml"))).toBe(join(m.shared, "config.toml"));
      expect(existsSync(join(codex, "sessions"))).toBe(false);
      expect(existsSync(join(codex, "history.jsonl"))).toBe(false);
    }
    // a session one profile's CLI writes stays in that profile
    mkdirSync(join(a.codex, "sessions", "2026"), { recursive: true });
    writeFileSync(join(a.codex, "sessions", "2026", "rollout.jsonl"), "profile A secret\n");
    mkdirSync(join(a.claude, "projects", "-work"), { recursive: true });
    writeFileSync(join(a.claude, "projects", "-work", "session.jsonl"), "profile A secret\n");
    expect(existsSync(join(b.codex, "sessions", "2026"))).toBe(false);
    expect(existsSync(join(b.claude, "projects"))).toBe(false);
    expect(existsSync(join(m.shared, "sessions", "2026"))).toBe(false);
  });

  it("a sign-in made inside a profile becomes the Mac's one login for every profile", () => {
    const m = machine();
    rmSync(join(m.shared, "auth.json"));
    const first = m.prepare("default");
    expect(first.codexAuth).toBe("none");
    // `codex login` ran in this profile and wrote a real file
    writeFileSync(join(first.codex, "auth.json"), JSON.stringify({ tokens: "signed-in-here" }));
    expect(m.prepare("default").codexAuth).toBe("adopted");
    expect(JSON.parse(readFileSync(join(m.shared, "auth.json"), "utf8")).tokens).toBe("signed-in-here");
    expect(lstatSync(join(first.codex, "auth.json")).isSymbolicLink()).toBe(true);
    // a second profile is signed in without doing anything
    const other = m.prepare("p-sam");
    expect(JSON.parse(readFileSync(join(other.codex, "auth.json"), "utf8")).tokens).toBe("signed-in-here");
  });

  it("a renewal that replaced the link keeps the newest login, never an older one", () => {
    const m = machine();
    const a = m.prepare("default");
    // the CLI renewed by writing a new file in place of the link
    rmSync(join(a.codex, "auth.json"));
    writeFileSync(join(a.codex, "auth.json"), JSON.stringify({ tokens: "renewed" }));
    utimesSync(join(m.shared, "auth.json"), new Date(1_000), new Date(1_000));
    m.prepare("default");
    expect(JSON.parse(readFileSync(join(m.shared, "auth.json"), "utf8")).tokens).toBe("renewed");
    // an older stray copy is dropped in favour of the shared one
    rmSync(join(a.codex, "auth.json"));
    writeFileSync(join(a.codex, "auth.json"), JSON.stringify({ tokens: "stale" }));
    utimesSync(join(a.codex, "auth.json"), new Date(500), new Date(500));
    m.prepare("default");
    expect(JSON.parse(readFileSync(join(a.codex, "auth.json"), "utf8")).tokens).toBe("renewed");
  });

  it("never overwrites the Mac's Codex settings with a profile's own copy", () => {
    const m = machine();
    const a = m.prepare("default");
    rmSync(join(a.codex, "config.toml"));
    writeFileSync(join(a.codex, "config.toml"), 'model = "profile-only"\n');
    m.prepare("default");
    expect(readFileSync(join(m.shared, "config.toml"), "utf8")).toBe('model = "gpt-5.6"\n');
    expect(lstatSync(join(a.codex, "config.toml")).isSymbolicLink()).toBe(false);
  });

  it("shareCredentialFile drops a dangling link and links nothing when there is no login", () => {
    const m = machine();
    const file = join(m.home, "p", "token.json");
    const shared = join(m.home, "shared", "token.json");
    expect(shareCredentialFile(file, shared)).toBe("none");
    expect(existsSync(file)).toBe(false);
  });

  it("changes nothing outside a profile (dev rigs, tests, self-hosting)", () => {
    const m = machine();
    const env: NodeJS.ProcessEnv = { CLAUDE_CONFIG_DIR: "/kept", CODEX_HOME: "/kept-too" };
    expect(prepareEngineHomes({ dataDir: m.profile("x"), profileId: null, env, home: m.home })).toBeNull();
    expect(env).toEqual({ CLAUDE_CONFIG_DIR: "/kept", CODEX_HOME: "/kept-too" });
  });
});
