import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProfileSwitcherDialog } from "./ProfileSwitcherDialog";

const state: DesktopProfilesState = {
  enabled: true, switchable: true, activeProfileId: "default",
  profiles: [
    { id: "p-sam", name: "Sam", locked: true, createdAt: "2", active: false },
    { id: "default", name: "Rithwik", locked: false, createdAt: "1", active: true },
  ],
};

function render(props: Partial<Parameters<typeof ProfileSwitcherDialog>[0]> = {}) {
  return renderToStaticMarkup(createElement(ProfileSwitcherDialog, {
    open: true, onClose: () => {}, onChanged: () => {}, state, ...props,
  }));
}

afterEach(() => vi.unstubAllGlobals());

describe("Switch account dialog", () => {
  it("lists every profile, the open one first, marks the locked one, and offers New profile", () => {
    vi.stubGlobal("window", { ogb: { profiles: {} } });
    const html = render();
    expect(html).toContain("Switch account");
    expect(html.indexOf("Rithwik")).toBeLessThan(html.indexOf("Sam"));
    expect(html).toContain('aria-label="Locked with a PIN"');
    expect(html).toContain("New profile");
  });

  it("renders nothing outside the desktop app, while closed, or before profiles load", () => {
    vi.stubGlobal("window", {});
    expect(render()).toBe("");
    vi.stubGlobal("window", { ogb: { profiles: {} } });
    expect(render({ open: false })).toBe("");
    expect(render({ state: null })).toBe("");
  });

  it("disables switching where the app cannot swap its server (development)", () => {
    vi.stubGlobal("window", { ogb: { profiles: {} } });
    const html = render({ state: { ...state, switchable: false } });
    expect(html).toContain("Switching profiles needs the installed app");
    // the other profile's row is disabled; the open one stays clickable (it just closes)
    expect(html.match(/<button[^>]*disabled=""[^>]*>(?:(?!<\/button>).)*Sam/s)).not.toBeNull();
  });
});
