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

/** `kiro-cli whoami` succeeds only for a signed-in account. */
function whoami(cli: string, env: Record<string, string | undefined>): Promise<boolean> {
  return new Promise((resolve) => {
    execCli(cli, ["whoami", "--format", "json"], { timeout: 8_000, maxBuffer: 65_536, env: env as NodeJS.ProcessEnv }, (error) => resolve(!error));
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
  // flow cannot run inside a background ACP session, so the snapshot (below)
  // reports it and the person signs in from the Engines page instead.
  pickAuthMethod: () => null,
  authFailure: "fail",
  isAuthenticated: (env, config) => whoami(config.cli || CLI, env),
  buildPromptText: (turn) => (turn.system ? `${turn.system}\n\n${turn.text}` : turn.text),
};

export const KiroAgentDriver = createAcpDriver(support);
