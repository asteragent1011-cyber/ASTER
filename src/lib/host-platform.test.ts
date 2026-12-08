import { describe, expect, it } from "vitest";
import { hostPlatform } from "./host-platform";

describe("hostPlatform", () => {
  it("trusts the desktop bridge, then the user agent", () => {
    expect(hostPlatform("win32", "Macintosh")).toBe("win32");
    expect(hostPlatform(undefined, "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)")).toBe("darwin");
    expect(hostPlatform(undefined, "Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe("win32");
    expect(hostPlatform(undefined, "Mozilla/5.0 (X11; Linux x86_64)")).toBe("linux");
    expect(hostPlatform("freebsd", "")).toBe("linux");
  });
});
