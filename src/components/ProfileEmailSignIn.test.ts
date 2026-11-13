import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { needsPinStep, otpInput, ProfileEmailSignIn } from "./ProfileEmailSignIn";
import { ProfileSwitcherDialog } from "./ProfileSwitcherDialog";

afterEach(() => vi.unstubAllGlobals());

const state = (emailSignIn: boolean): DesktopProfilesState => ({
  enabled: true, switchable: true, activeProfileId: "default", emailSignIn,
  profiles: [{ id: "default", name: "Rithwik", email: "me@gmail.com", locked: false, createdAt: "1", active: true }],
});

describe("Gmail sign-in for profiles", () => {
  it("keeps only the 8 digits of an emailed code", () => {
    expect(otpInput(" 2468-1357 9")).toBe("24681357");
  });

  it("offers a PIN to a new profile and to one reopened by email, not to an open one", () => {
    expect(needsPinStep({ created: true, locked: false })).toBe(true);
    expect(needsPinStep({ created: false, locked: true })).toBe(true);
    expect(needsPinStep({ created: false, locked: false })).toBe(false);
  });

  it("starts by asking for the Gmail address", () => {
    const html = renderToStaticMarkup(createElement(ProfileEmailSignIn, { bridge: {} as DesktopProfilesBridge, activeProfileId: "default" }));
    expect(html).toContain('type="email"');
    expect(html).toContain("Email me a code");
  });

  it("with Supabase: password sign-in, new account, and an emailed link", () => {
    const html = renderToStaticMarkup(createElement(ProfileEmailSignIn, { bridge: {} as DesktopProfilesBridge, provider: "supabase", activeProfileId: "default" }));
    expect(html).toContain('type="password"');
    expect(html).toContain("Create account");
    expect(html).toContain("Email me a link");
    expect(html).not.toContain("8-digit");
  });

  it("appears in Switch account only when an ASTER account service is set up", () => {
    vi.stubGlobal("window", { ogb: { profiles: {} } });
    const render = (emailSignIn: boolean) => renderToStaticMarkup(createElement(ProfileSwitcherDialog, {
      open: true, onClose: () => {}, onChanged: () => {}, state: state(emailSignIn),
    }));
    expect(render(true)).toContain("Sign in with Gmail");
    expect(render(false)).not.toContain("Sign in with Gmail");
  });
});
