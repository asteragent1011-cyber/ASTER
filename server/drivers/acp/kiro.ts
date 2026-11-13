// Kiro — AWS's agentic IDE, through its CLI's ACP server (`kiro-cli acp`,
// JSON-RPC over stdio; https://kiro.dev/docs/cli/acp/). The generic protocol
// runtime lives in acp/core.ts; this file is only Kiro's specifics.
//
// Sign-in is Kiro's own (`kiro-cli login`: Builder ID, Identity Center,
// Google or GitHub). ASTER never sees a Kiro credential.
//
// Per-profile isolation: a local profile's server points KIRO_HOME at
// DATA_DIR/engine-homes/kiro, which holds Kiro's sessions, settings and
// agents, so one profile's Kiro conversations are never in another's home.
// Kiro CLI keeps its sign-in outside KIRO_HOME (Application Support on
// macOS; verified with kiro-cli 3.3.0: `KIRO_HOME=<empty dir> kiro-cli
// whoami` is still signed in), so every profile uses the Mac's one Kiro login.
import { DATA_DIR, PROFILE_ID } from "../../config.ts";
import { engineHome } from "../../engine-homes.ts";
import { execCli } from "../../procs.ts";
import { createAcpDriver, type AcpSupport } from "./core.ts";

const CLI = "kiro-cli";

/** The KIRO_HOME a profile's server gives Kiro, or null outside a profile. */
export function kiroHome(profileId: string | null = PROFILE_ID, dataDir = DATA_DIR): string | null {
  return profileId ? engineHome(dataDir, "kiro") : null;
}

/** What to run to sign in: the Mac's one Kiro login, for every profile. */
export function kiroSignInCommand(): string {
  return `${CLI} login`;
}

/** Whether `kiro-cli whoami --format json` describes a signed-in account.
 * Kiro CLI 3.3.0 prints {"accountType":"SocialGoogle","provider":"Google",
 * "email":…}; Builder ID / Identity Center logins carry other fields. Any
 * account field counts; an empty or non-JSON answer with exit code 0 still
 * counts when it says something (older CLIs print plain text). Nothing from
 * the answer is kept or logged. */
export function kiroWhoamiSignedIn(exitOk: boolean, stdout: string): boolean {
  if (!exitOk) return false;
  const text = stdout.trim();
  if (!text) return false;
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
    const account = parsed as Record<string, unknown>;
    return ["email", "accountType", "provider", "userId", "startUrl", "username"].some((key) =>
      typeof account[key] === "string" && (account[key] as string).trim() !== "");
  } catch {
    return !/not\s+(?:logged|signed)\s+in/i.test(text);
  }
}

function whoami(cli: string, env: Record<string, string | undefined>): Promise<boolean> {
  return new Promise((resolve) => {
    execCli(cli, ["whoami", "--format", "json"], { timeout: 8_000, maxBuffer: 65_536, env: env as NodeJS.ProcessEnv },
      (error, stdout) => resolve(kiroWhoamiSignedIn(!error, stdout ?? "")));
  });
}

// Kiro chooses among the models the signed-in plan allows; ASTER does not
// pin a model id it cannot verify, so turns run Kiro's own selection.
const MODELS = {
  default: "auto",
  options: [{ id: "auto", label: "Auto (Kiro picks)" }],
};

const support: AcpSupport = {
  driverKind: "kiroAgent",
  displayName: "Kiro",
  models: MODELS,
  defaultCli: CLI,
  nativeSource: "kiro.acp",
  loginNote: `Kiro CLI is not signed in — run \`${kiroSignInCommand()}\` in a terminal`,
  install: {
    command: {
      darwin: "curl -fsSL https://cli.kiro.dev/install | bash",
      linux: "curl -fsSL https://cli.kiro.dev/install | bash",
    },
    docsUrl: "https://kiro.dev/docs/cli/",
    signInCommand: kiroSignInCommand(),
  },
  spawnArgs: () => ["acp"],
  // Kiro's own login, inside its home; no provider keys ride along.
  credentialEnv: [],
  transformEnv: (env) => {
    const home = kiroHome();
    if (home) env.KIRO_HOME = home;
  },
  // Kiro offers its sign-in as an auth method only when signed out; that
  // flow cannot run inside a background ACP session. Ride the CLI's own
  // login instead: the pre-turn `whoami` check (isAuthenticated) already
  // stops a signed-out turn with the sign-in note. ("fail" here would refuse
  // every turn, signed in or not, since no method is ever picked.)
  pickAuthMethod: () => null,
  authFailure: "continue",
  isAuthenticated: (env, config) => whoami(config.cli || CLI, env),
  buildPromptText: (turn) => (turn.system ? `${turn.system}\n\n${turn.text}` : turn.text),
};

export const KiroAgentDriver = createAcpDriver(support);
