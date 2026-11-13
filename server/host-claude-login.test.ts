import { describe, expect, it, vi } from "vitest";

import { createHostClaudeLogin, parseHostClaudeLogin } from "./host-claude-login.ts";

const login = (accessToken: string, expiresAt: number) =>
  JSON.stringify({ claudeAiOauth: { accessToken, refreshToken: "never-used", expiresAt }, mcpOAuth: {} });

describe("lending the Mac's Claude login to a profile", () => {
  it("reads only the access token from Claude Code's stored login", () => {
    expect(parseHostClaudeLogin(login("at-1", 123))).toEqual({ accessToken: "at-1", expiresAt: 123 });
    expect(parseHostClaudeLogin("not json")).toBeNull();
    expect(parseHostClaudeLogin(JSON.stringify({ claudeAiOauth: {} }))).toBeNull();
  });

  it("lends a valid token, and none when the Mac is signed out", () => {
    let stored: string | null = login("at-1", Date.now() + 3_600_000);
    const host = createHostClaudeLogin({ reader: { read: () => stored, readAsync: async () => stored }, renew: async () => {} });
    host.start();
    expect(host.accessToken()).toBe("at-1");
    stored = null;
    host.stop();
    const signedOut = createHostClaudeLogin({ reader: { read: () => null, readAsync: async () => null }, renew: async () => {} });
    signedOut.start();
    expect(signedOut.accessToken()).toBeNull();
    signedOut.stop();
  });

  it("asks the Mac's own Claude to renew a token about to expire, then reads it again", async () => {
    let clock = 1_000_000;
    let stored = login("old", clock + 5 * 60_000);
    const renew = vi.fn(async () => { stored = login("renewed", clock + 8 * 3_600_000); });
    const host = createHostClaudeLogin({ reader: { read: () => stored, readAsync: async () => stored }, renew, now: () => clock });
    host.start();
    await host.check();
    expect(renew).toHaveBeenCalledTimes(1);
    expect(host.accessToken()).toBe("renewed");
    // an expired token is never lent
    clock += 9 * 3_600_000;
    renew.mockImplementation(async () => {});
    await host.check();
    expect(host.accessToken()).toBeNull();
    host.stop();
  });
});
