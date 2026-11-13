// The Mac's own Claude Code login, lent to every local profile.
//
// A profile's Claude runs with its own CLAUDE_CONFIG_DIR
// (DATA_DIR/engine-homes/claude), so its session transcripts never land in
// ~/.claude or in another profile. Claude Code keys its macOS Keychain login
// by config folder, so that folder starts signed out. Instead of a second
// login, ASTER reads the access token from the Mac's own login (Keychain item
// "Claude Code-credentials", or ~/.claude/.credentials.json on Linux) and
// hands only that token to the CLI as CLAUDE_CODE_OAUTH_TOKEN.
//
// ASTER never refreshes or rewrites the Mac's login itself (refresh tokens
// rotate; a second writer could sign the terminal out). When the token is
// close to expiry, it asks the Mac's own `claude` to renew it with a one-line
// prompt that saves no session (--no-session-persistence), then reads again.
import { execFile, execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { join } from "node:path";

import { augmentedPath } from "./env-path.ts";

const SERVICE = "Claude Code-credentials";
const RENEW_BEFORE_MS = 15 * 60_000;
const CHECK_EVERY_MS = 5 * 60_000;

export interface HostClaudeToken {
  accessToken: string;
  expiresAt: number;
}

/** The access token inside Claude Code's stored login JSON, or null. */
export function parseHostClaudeLogin(raw: string): HostClaudeToken | null {
  try {
    const oauth = (JSON.parse(raw) as { claudeAiOauth?: { accessToken?: unknown; expiresAt?: unknown } }).claudeAiOauth;
    if (typeof oauth?.accessToken !== "string" || !oauth.accessToken) return null;
    const expiresAt = Number(oauth.expiresAt);
    return { accessToken: oauth.accessToken, expiresAt: Number.isFinite(expiresAt) ? expiresAt : 0 };
  } catch {
    return null;
  }
}

interface Reader {
  /** The stored login JSON, or null when there is none. */
  read(): string | null;
  readAsync(): Promise<string | null>;
}

function defaultReader(platform = process.platform, home = homedir()): Reader {
  if (platform === "darwin") {
    const args = ["find-generic-password", "-a", userInfo().username, "-s", SERVICE, "-w"];
    return {
      read: () => {
        try {
          return execFileSync("/usr/bin/security", args, { encoding: "utf8", timeout: 5_000, stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
        } catch {
          return null;
        }
      },
      readAsync: () => new Promise((resolve) => {
        execFile("/usr/bin/security", args, { encoding: "utf8", timeout: 5_000 }, (error, stdout) => resolve(error ? null : stdout.trim() || null));
      }),
    };
  }
  const file = join(home, ".claude", ".credentials.json");
  const read = () => {
    try {
      return readFileSync(file, "utf8");
    } catch {
      return null;
    }
  };
  return { read, readAsync: async () => read() };
}

/** Ask the Mac's own Claude Code (default config, its own Keychain login) to
 * renew its token. One tiny prompt; no session is saved anywhere. */
function renewWithHostClaude(): Promise<void> {
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: augmentedPath() };
  for (const key of ["CLAUDE_CONFIG_DIR", "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY", "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT"]) delete env[key];
  return new Promise((resolve) => {
    execFile("claude", ["-p", "--no-session-persistence", "--model", "haiku", "--output-format", "text", "Reply with OK."],
      { env, cwd: tmpdir(), timeout: 90_000, maxBuffer: 65_536 }, (error) => {
        if (error) console.warn(`[claude] could not renew the Mac's Claude login: ${error.message.split("\n")[0]}`);
        resolve();
      });
  });
}

export function createHostClaudeLogin(options: { reader?: Reader; renew?: () => Promise<void>; now?: () => number } = {}) {
  const reader = options.reader ?? defaultReader();
  const renew = options.renew ?? renewWithHostClaude;
  const now = options.now ?? Date.now;
  let token: HostClaudeToken | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let renewing: Promise<void> | null = null;

  const valid = (candidate: HostClaudeToken | null) => candidate && (candidate.expiresAt === 0 || candidate.expiresAt > now() + 60_000) ? candidate : null;

  async function check(): Promise<void> {
    token = parseHostClaudeLogin((await reader.readAsync()) ?? "") ?? token;
    if (token && token.expiresAt && token.expiresAt - now() < RENEW_BEFORE_MS) {
      // one renewal at a time; a check that arrives meanwhile waits for it
      renewing ??= renew().finally(() => { renewing = null; });
      await renewing;
      token = parseHostClaudeLogin((await reader.readAsync()) ?? "") ?? token;
    }
  }

  return {
    /** Read now (synchronously, at boot) and keep it fresh in the background. */
    start(): void {
      token = parseHostClaudeLogin(reader.read() ?? "");
      if (timer) return;
      void check();
      timer = setInterval(() => void check(), CHECK_EVERY_MS);
      timer.unref?.();
    },
    stop(): void {
      if (timer) clearInterval(timer);
      timer = null;
    },
    check,
    /** The token to lend a profile's Claude now, or null (signed out on this
     * Mac, or expired and not yet renewed). */
    accessToken(): string | null {
      return valid(token)?.accessToken ?? null;
    },
  };
}

let shared: ReturnType<typeof createHostClaudeLogin> | null = null;

/** Profile servers only (engine-homes.ts): lend the Mac's Claude login. */
export function startHostClaudeLoginSharing(): void {
  shared ??= createHostClaudeLogin();
  shared.start();
}

/** The Mac's Claude access token while sharing is on, else null. */
export function hostClaudeAccessToken(): string | null {
  return shared?.accessToken() ?? null;
}
