import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { createProfileEmailSignIn, profileSignInURL } from "../electron/profile-email-signin.mjs";
import { createProfile, ensureProfiles, profileDir, readRegistry } from "../electron/profiles.mjs";
import { startControlPlaneStub, type ControlPlaneStub } from "./testing/control-plane-stub.ts";

let stub: ControlPlaneStub;
const roots: string[] = [];
beforeAll(async () => { stub = await startControlPlaneStub(); });
afterAll(async () => { await stub.close(); });
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function setup(now = () => Date.now()) {
  const home = mkdtempSync(join(tmpdir(), "aster-email-profiles-"));
  roots.push(home);
  const root = join(home, ".aster");
  ensureProfiles(root);
  return { root, signIn: createProfileEmailSignIn({ root, baseURL: stub.url, now }) };
}

describe("email sign-in for local profiles", () => {
  it("is off unless an ASTER account service is configured, never upstream by default", () => {
    expect(profileSignInURL({})).toBe("");
    expect(profileSignInURL({ ASTER_ACCOUNTS_URL: "http://evil.example/" })).toBe("");
    expect(profileSignInURL({ ASTER_ACCOUNTS_URL: "https://accounts.aster.example" })).toBe("https://accounts.aster.example");
    const off = createProfileEmailSignIn({ root: "/nowhere" });
    expect(off.enabled()).toBe(false);
  });

  it("creates one isolated profile per proven Gmail address, then reopens it", async () => {
    const { root, signIn } = setup();
    await signIn.start(" Sam.Lee@Gmail.com ");
    const first = await signIn.findOrCreate("sam.lee@gmail.com", stub.otp);
    expect(first).toMatchObject({ email: "sam.lee@gmail.com", created: true, name: "Sam Lee", locked: false });
    expect(first.profileId).toMatch(/^p-/);
    expect(profileDir(root, first.profileId)).toBe(join(root, "profiles", first.profileId));
    expect(readRegistry(root)!.profiles.find(p => p.id === first.profileId)!.email).toBe("sam.lee@gmail.com");

    const again = await signIn.findOrCreate("SAM.LEE@gmail.com", stub.otp);
    expect(again).toMatchObject({ profileId: first.profileId, created: false });
    expect(readRegistry(root)!.profiles.filter(p => p.email === "sam.lee@gmail.com")).toHaveLength(1);
    expect(stub.calls).toContain("POST /api/auth/email-otp/send-verification-otp");
  });

  it("looks nothing up and creates nothing for a wrong code", async () => {
    const { root, signIn } = setup();
    const before = readRegistry(root)!.profiles.length;
    await expect(signIn.findOrCreate("kai@gmail.com", "00000000")).rejects.toThrow(/not right|expired/);
    await expect(signIn.findOrCreate("kai@gmail.com", "123")).rejects.toThrow(/8-digit/);
    expect(readRegistry(root)!.profiles).toHaveLength(before);
  });

  it("a proven email opens its locked profile once, for a few minutes (PIN recovery)", async () => {
    let clock = 1_000;
    const { root, signIn } = setup(() => clock);
    const locked = createProfile(root, { name: "Kai", email: "kai@gmail.com", passcode: "4321" });
    expect(signIn.hasGrant(locked.id)).toBe(false);
    const result = await signIn.findOrCreate("kai@gmail.com", stub.otp);
    expect(result).toMatchObject({ profileId: locked.id, created: false, locked: true });
    expect(signIn.hasGrant(locked.id)).toBe(true);
    expect(signIn.consumeGrant(locked.id)).toBe(true);
    expect(signIn.consumeGrant(locked.id)).toBe(false);
    await signIn.findOrCreate("kai@gmail.com", stub.otp);
    clock += 5 * 60_000 + 1;
    expect(signIn.consumeGrant(locked.id)).toBe(false);
  });

  it("links a proven email to an existing profile, one profile per email", async () => {
    const { root, signIn } = setup();
    await signIn.link("default", "me@gmail.com", stub.otp);
    expect(readRegistry(root)!.profiles.find(p => p.id === "default")!.email).toBe("me@gmail.com");
    const other = createProfile(root, { name: "Other" });
    await expect(signIn.link(other.id, "me@gmail.com", stub.otp)).rejects.toThrow(/already uses that email/);
    expect(() => createProfile(root, { name: "Dup", email: "ME@gmail.com" })).toThrow(/already uses that email/);
  });
});
