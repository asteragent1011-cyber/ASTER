import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { createProfile, ensureProfiles, profileDir } from "../electron/profiles.mjs";
import { dataDirAliases } from "./config.ts";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function home() {
  const dir = mkdtempSync(join(tmpdir(), "aster-alias-"));
  roots.push(dir);
  return dir;
}

describe("dataDirAliases", () => {
  it("names the ~/.openmausbot link left by the move", () => {
    const h = home();
    mkdirSync(join(h, ".aster"));
    symlinkSync(join(h, ".aster"), join(h, ".openmausbot"));
    expect(dataDirAliases(join(h, ".aster"), h)).toEqual([join(h, ".openmausbot")]);
  });

  it("ignores a real legacy folder and a link to somewhere else", () => {
    const h = home();
    mkdirSync(join(h, ".aster"));
    mkdirSync(join(h, ".openmausbot"));
    expect(dataDirAliases(join(h, ".aster"), h)).toEqual([]);
    mkdirSync(join(h, "elsewhere"));
    symlinkSync(join(h, "elsewhere"), join(h, ".opengrokbot"));
    expect(dataDirAliases(join(h, ".aster"), h)).toEqual([]);
  });

  it("lets the default profile accept paths saved before the flat folder moved into it", () => {
    const h = home();
    const root = join(h, ".aster");
    mkdirSync(join(root, "attachments"), { recursive: true });
    writeFileSync(join(root, "bots.json"), "[]");
    symlinkSync(root, join(h, ".openmausbot"));
    expect(ensureProfiles(root)).toBe("migrated");
    expect(dataDirAliases(profileDir(root, "default"), h)).toEqual([root, join(h, ".openmausbot")]);
    // another profile never claims the old flat folder's paths
    const other = createProfile(root, { name: "Sam" });
    expect(dataDirAliases(profileDir(root, other.id), h)).toEqual([]);
  });

  it("is empty when the data folder does not exist", () => {
    expect(dataDirAliases(join(home(), ".aster"))).toEqual([]);
  });
});
