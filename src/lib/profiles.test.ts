import { describe, expect, it, vi } from "vitest";

import { activeProfile, canSwitchAccount, orderedProfiles, pinInput, pinProblem, profileErrorMessage, profileInitial, switchProfile } from "./profiles";

const profile = (id: string, extra: Partial<DesktopProfile> = {}): DesktopProfile =>
  ({ id, name: id, locked: false, createdAt: `2026-11-1${id.length}`, active: false, ...extra });

function bridge(): DesktopProfilesBridge {
  return {
    list: vi.fn(), create: vi.fn(), unlock: vi.fn(), update: vi.fn(), delete: vi.fn(), setSharedClaudeToken: vi.fn(),
    emailStart: vi.fn(), findOrCreateByEmail: vi.fn(), linkEmail: vi.fn(), setPinAfterEmail: vi.fn(),
    accountStart: vi.fn(), accountWait: vi.fn(), accountCancel: vi.fn(), accountSignOut: vi.fn(),
    switch: vi.fn(async (id: string) => ({ enabled: true, activeProfileId: id, profiles: [], switchable: true })),
  };
}

describe("renderer profile switching", () => {
  it("asks the desktop to switch, sending a passcode only for a locked profile", async () => {
    const b = bridge();
    await switchProfile(b, profile("sam"), "ignored");
    expect(b.switch).toHaveBeenLastCalledWith("sam", undefined);
    await switchProfile(b, profile("kai", { locked: true }), "1234");
    expect(b.switch).toHaveBeenLastCalledWith("kai", "1234");
  });

  it("never calls the desktop for a locked profile without a passcode", async () => {
    const b = bridge();
    await expect(switchProfile(b, profile("kai", { locked: true }))).rejects.toThrow(/passcode/);
    expect(b.switch).not.toHaveBeenCalled();
  });

  it("surfaces a wrong passcode without Electron's channel prefix", async () => {
    const b = bridge();
    vi.mocked(b.switch).mockRejectedValueOnce(new Error("Error invoking remote method 'profiles:switch': Error: That passcode is not right"));
    const failure = await switchProfile(b, profile("kai", { locked: true }), "0000").catch((error: unknown) => error);
    expect(profileErrorMessage(failure)).toBe("That passcode is not right");
  });

  it("lists the open profile first, then by creation", () => {
    const state: DesktopProfilesState = {
      enabled: true, activeProfileId: "b", switchable: true,
      profiles: [profile("ccc"), profile("b", { active: true }), profile("aa")],
    };
    expect(orderedProfiles(state).map(p => p.id)).toEqual(["b", "aa", "ccc"]);
    expect(orderedProfiles(null)).toEqual([]);
  });

  it("validates 4 to 6 digit PINs like the desktop and draws initials", () => {
    expect(pinProblem("")).toBeNull();
    expect(pinProblem("123")).toBe("short");
    expect(pinProblem("1234")).toBeNull();
    expect(pinProblem("123456")).toBeNull();
    expect(pinProblem("1234567")).toBe("long");
    expect(pinProblem("12a4")).toBe("digits");
    expect(pinInput(" 12-34 5678")).toBe("123456");
    expect(profileInitial("  émile ")).toBe("É");
    expect(profileInitial("")).toBe("?");
  });
});

describe("Switch account availability", () => {
  const state = (enabled: boolean): DesktopProfilesState => ({
    enabled, activeProfileId: enabled ? "default" : null, switchable: true,
    profiles: enabled ? [profile("default", { active: true, name: "Rithwik" }), profile("sam")] : [],
  });
  it("is offered only by the desktop app with profiles on", () => {
    expect(canSwitchAccount(null)).toBe(false);
    expect(canSwitchAccount(state(false))).toBe(false);
    expect(canSwitchAccount(state(true))).toBe(true);
    expect(activeProfile(state(true))?.name).toBe("Rithwik");
    expect(activeProfile(null)).toBeNull();
  });
});
