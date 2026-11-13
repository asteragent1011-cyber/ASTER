import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { antigravityProfileAuthenticated, prepareAntigravityProfile } from "./antigravity-acp.ts";
import type { AntigravityRuntime } from "./antigravity-runtime.ts";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const runtime = { harnessPath: "/fixture/antigravity", version: "1.0.0" } as unknown as AntigravityRuntime;

describe("one Antigravity sign-in for every local profile", () => {
  it("links each profile's token file to the shared one, keeping each profile's history apart", async () => {
    const root = mkdtempSync(join(tmpdir(), "aster-agy-share-"));
    roots.push(root);
    const shared = join(root, "shared-auth", "antigravity", "x");
    const prepare = (profile: string) => prepareAntigravityProfile({
      instanceId: "antigravity", runtime, baseDir: join(root, "profiles", profile), sharedTokenDirectory: shared,
    });

    // the default profile was signed in before profiles existed
    const first = await prepare("default");
    writeFileSync(first.tokenPath, JSON.stringify({ token: "google-login" }));
    // next start: that sign-in becomes the shared one
    await prepare("default");
    expect(lstatSync(first.tokenPath).isSymbolicLink()).toBe(true);
    expect(JSON.parse(readFileSync(join(shared, "acp_token.json"), "utf8")).token).toBe("google-login");

    // a new profile is signed in at once
    const second = await prepare("p-sam");
    expect(await antigravityProfileAuthenticated(second)).toBe(true);
    expect(second.directory).not.toBe(first.directory);
    // its own Antigravity history lives in its own folder
    writeFileSync(join(second.directory, "history.json"), "sam");
    expect(existsSync(join(first.directory, "history.json"))).toBe(false);
  });

  it("keeps the sign-in inside the profile when sharing is off (no profiles)", async () => {
    const root = mkdtempSync(join(tmpdir(), "aster-agy-share-"));
    roots.push(root);
    const profile = await prepareAntigravityProfile({ instanceId: "antigravity", runtime, baseDir: root, sharedTokenDirectory: null });
    writeFileSync(profile.tokenPath, "{}");
    await prepareAntigravityProfile({ instanceId: "antigravity", runtime, baseDir: root, sharedTokenDirectory: null });
    expect(lstatSync(profile.tokenPath).isSymbolicLink()).toBe(false);
  });
});
