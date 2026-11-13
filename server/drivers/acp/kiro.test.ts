import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { BUILT_IN_DRIVERS } from "../builtIn.ts";
import { KiroAgentDriver, kiroHome, kiroSignInCommand, kiroWhoamiSignedIn } from "./kiro.ts";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

/** A stand-in kiro-cli: --version, and whoami that succeeds only when the
 * KIRO_HOME it runs with holds a sign-in marker. */
function fakeKiro() {
  const dir = mkdtempSync(join(tmpdir(), "aster-kiro-"));
  dirs.push(dir);
  const cli = join(dir, "kiro-cli");
  writeFileSync(cli, `#!/bin/sh
case "$1" in
  --version) echo "kiro-cli 2.40.0" ;;
  whoami) [ -f "\${KIRO_HOME:-$HOME/.kiro}/signed-in" ] && echo '{"accountType":"SocialGoogle","provider":"Google","email":"user@example.com"}' && exit 0; echo "Not logged in" >&2; exit 1 ;;
  *) exit 2 ;;
esac
`);
  chmodSync(cli, 0o755);
  return { dir, cli };
}

describe("Kiro over ACP", () => {
  it("is registered and launches `kiro-cli acp`", () => {
    expect(BUILT_IN_DRIVERS.some((driver) => driver.driverKind === "kiroAgent")).toBe(true);
    expect(KiroAgentDriver.metadata.displayName).toBe("Kiro");
    expect(KiroAgentDriver.install?.command?.darwin).toContain("cli.kiro.dev");
  });

  it("keeps each profile's Kiro sessions in its own home, with the Mac's one Kiro login", () => {
    expect(kiroHome(null, "/data")).toBeNull();
    expect(kiroHome("default", "/Users/me/.aster/profiles/default")).toBe(join("/Users/me/.aster/profiles/default", "engine-homes", "kiro"));
    expect(kiroHome("p-sam", "/Users/me/.aster/profiles/p-sam")).not.toBe(kiroHome("default", "/Users/me/.aster/profiles/default"));
    // no per-profile sign-in: Kiro keeps its login outside KIRO_HOME
    expect(kiroSignInCommand()).toBe("kiro-cli login");
    expect(KiroAgentDriver.install?.signInCommand).toBe("kiro-cli login");
  });

  // The stand-in CLI is a POSIX shell script; Windows cannot run it as a binary.
  it.skipIf(process.platform === "win32")("reports signed out, then ready, from `kiro-cli whoami`", async () => {
    const { dir, cli } = fakeKiro();
    const home = join(dir, "kiro-home");
    const instance = await KiroAgentDriver.create({
      instanceId: "kiro", displayName: "Kiro", enabled: true,
      config: KiroAgentDriver.decodeConfig({ cli }), environment: { KIRO_HOME: home },
    });
    try {
      const out = await instance.snapshot();
      expect(out.state).toBe("available");
      expect(out.authenticated).toBe(false);
      writeFileSync(join(dir, "kiro-home-marker"), "");
      rmSync(home, { recursive: true, force: true });
      const { mkdirSync } = await import("node:fs");
      mkdirSync(home, { recursive: true });
      writeFileSync(join(home, "signed-in"), "");
      expect((await instance.snapshot()).authenticated).toBe(true);
    } finally {
      await instance.dispose();
    }
  });

  it("reads Kiro CLI 3.3's whoami answer as signed in", () => {
    expect(kiroWhoamiSignedIn(true, '{"accountType":"SocialGoogle","provider":"Google","email":"user@example.com"}\n')).toBe(true);
    expect(kiroWhoamiSignedIn(true, '{"accountType":"BuilderId","userId":"u-123"}')).toBe(true);
    expect(kiroWhoamiSignedIn(true, '{"startUrl":"https://example.awsapps.com/start"}')).toBe(true);
    expect(kiroWhoamiSignedIn(true, "{}")).toBe(false);
    expect(kiroWhoamiSignedIn(true, '{"email":""}')).toBe(false);
    expect(kiroWhoamiSignedIn(true, "")).toBe(false);
    expect(kiroWhoamiSignedIn(true, "Logged in as user@example.com")).toBe(true);
    expect(kiroWhoamiSignedIn(true, "Not logged in")).toBe(false);
    expect(kiroWhoamiSignedIn(false, '{"email":"user@example.com"}')).toBe(false);
  });

  it("does not refuse turns for want of an auth method: Kiro rides its own login", () => {
    const source = readFileSync(new URL("./kiro.ts", import.meta.url), "utf8");
    expect(source).toMatch(/pickAuthMethod: \(\) => null,\s*authFailure: "continue",/);
  });

  it("shows as unavailable, not broken, when kiro-cli is not installed", async () => {
    const instance = await KiroAgentDriver.create({
      instanceId: "kiro", displayName: "Kiro", enabled: true,
      config: KiroAgentDriver.decodeConfig({ cli: "/nonexistent/kiro-cli" }), environment: {},
    });
    try {
      expect((await instance.snapshot()).state).toBe("unavailable");
    } finally {
      await instance.dispose();
    }
  });
});
