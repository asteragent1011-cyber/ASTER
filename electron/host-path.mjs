// A Finder-launched app inherits launchd's minimal PATH (/usr/bin:/bin:…),
// not the shell's, so CLIs installed in ~/.local/bin (claude, kiro-cli) or by
// Homebrew are invisible to it. The harness server augments PATH for its own
// engine spawns (server/env-path.ts); this gives the desktop process, and the
// server it forks, the same well-known install folders up front.
import { posix } from "node:path";

export function withHostBinDirs(current, home, platform = process.platform) {
  if (platform === "win32") return current ?? "";
  // POSIX rules for a POSIX PATH, whatever OS evaluates this (tests on Windows).
  const { delimiter, join } = posix;
  const parts = (current ?? "").split(delimiter).filter(Boolean);
  const wanted = [
    join(home, ".local", "bin"),
    platform === "darwin" ? "/opt/homebrew/bin" : null,
    "/usr/local/bin",
  ].filter(Boolean);
  const missing = wanted.filter((dir) => !parts.includes(dir));
  return [...missing, ...parts].join(delimiter);
}
