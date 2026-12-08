// The setup tutorial: a short, skippable walkthrough of what ASTER is and how
// to get a first engine running. It follows the welcome flow (and the guided
// tour the welcome flow hands over to) rather than competing with it, opens
// once per profile, and can be replayed from Settings.
//
// Completion lives in this window's localStorage on purpose: each desktop
// profile has its own session partition (electron/main.mjs), so a new profile
// gets the tutorial once, and an existing one never sees it twice. Kept pure
// so the decisions are unit tested without React.
import type { EngineInstall, InstanceInfo } from "@/state/store";
import type { HostPlatform } from "./host-platform";

export const TUTORIAL_KEY = "aster.tutorialCompleted";
/** Fired on window to open the tutorial from anywhere (Settings → Replay). */
export const TUTORIAL_OPEN_EVENT = "aster:setup-tutorial-open";

export const TUTORIAL_STEPS = ["welcome", "engines", "bots", "profiles", "start"] as const;
export type TutorialStep = (typeof TUTORIAL_STEPS)[number];

type ReadStorage = Pick<Storage, "getItem"> | undefined;
type WriteStorage = Pick<Storage, "setItem"> | undefined;

function defaultStorage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

export function tutorialCompleted(storage: ReadStorage = defaultStorage()): boolean {
  try {
    return storage?.getItem(TUTORIAL_KEY) === "true";
  } catch {
    return false;
  }
}

/** Skip, Escape and Finish all land here: the tutorial never opens itself
 * again. A storage failure only means it may come back next launch. */
export function markTutorialCompleted(storage: WriteStorage = defaultStorage()): void {
  try {
    storage?.setItem(TUTORIAL_KEY, "true");
  } catch {
    // storage unavailable: dismissed for this page only
  }
}

export function openSetupTutorial(target: Pick<EventTarget, "dispatchEvent"> = window): void {
  target.dispatchEvent(new Event(TUTORIAL_OPEN_EVENT));
}

/** Whether the tutorial should open by itself now. It waits until the
 * server's config has arrived and nothing else is introducing the app: the
 * welcome flow, the guided tour after it, and Settings. Remote clients and
 * hosted members (who do not own this computer's engines) never get it. */
export function tutorialDue(input: {
  completed: boolean;
  configLoaded: boolean;
  welcomePending: boolean;
  welcomeOpen: boolean;
  tourOpen: boolean;
  settingsOpen: boolean;
  remoteClient: boolean;
  ownsComputer: boolean;
}): boolean {
  if (input.completed || !input.configLoaded || input.remoteClient || !input.ownsComputer) return false;
  return !input.welcomePending && !input.welcomeOpen && !input.tourOpen && !input.settingsOpen;
}

export function nextStep(step: TutorialStep): TutorialStep | null {
  return TUTORIAL_STEPS[TUTORIAL_STEPS.indexOf(step) + 1] ?? null;
}

export function previousStep(step: TutorialStep): TutorialStep | null {
  const index = TUTORIAL_STEPS.indexOf(step);
  return index > 0 ? TUTORIAL_STEPS[index - 1]! : null;
}

/** What a key press does inside the tutorial. Escape always skips. */
export function tutorialKeyAction(key: string): "skip" | null {
  return key === "Escape" ? "skip" : null;
}

/** The words that differ by OS, filled into the tutorial's copy. */
export function platformWords(platform: HostPlatform): { device: string; terminal: string; shortcut: string } {
  if (platform === "darwin") return { device: "this Mac", terminal: "Terminal", shortcut: "Option ⌥ + Command ⌘" };
  if (platform === "win32") return { device: "this PC", terminal: "PowerShell", shortcut: "Alt + Ctrl" };
  return { device: "this computer", terminal: "a terminal", shortcut: "Alt + Ctrl" };
}

// ── engines ────────────────────────────────────────────────────────────

/** The four engines the tutorial checks, by instance id, with the driver to
 * fall back on when someone renamed or re-added the instance. */
export const TUTORIAL_ENGINES = [
  { id: "ollama", driver: "ollama", name: "Ollama" },
  { id: "claude", driver: "claudeAgent", name: "Claude Code" },
  { id: "codex", driver: "codex", name: "Codex" },
  { id: "kiro", driver: "kiroAgent", name: "Kiro CLI" },
] as const;

export type EngineStatus = "ready" | "signIn" | "missing";

export interface EngineRow {
  id: string;
  name: string;
  status: EngineStatus;
  /** What to paste in Terminal next: install when missing, sign in when
   * installed but signed out. Null when ready or when there is none here. */
  command: string | null;
  docsUrl?: string;
}

export function findEngine(instances: InstanceInfo[], engine: (typeof TUTORIAL_ENGINES)[number]): InstanceInfo | undefined {
  return instances.find((instance) => instance.instanceId === engine.id) ??
    instances.find((instance) => instance.driverKind === engine.driver);
}

export function engineStatus(instance: InstanceInfo | undefined): EngineStatus {
  if (!instance || instance.snapshot.state !== "available") return "missing";
  return instance.snapshot.authenticated === false ? "signIn" : "ready";
}

/** One row per tutorial engine. Install commands come from the server's
 * driver metadata (the same ones Settings → Engines shows), so the
 * tutorial never drifts from what actually works on this platform. */
export function engineRows(
  instances: InstanceInfo[],
  commandFor: (install: EngineInstall | undefined) => string | null,
): EngineRow[] {
  return TUTORIAL_ENGINES.map((engine) => {
    const instance = findEngine(instances, engine);
    const status = engineStatus(instance);
    const command = status === "missing"
      ? commandFor(instance?.install)
      : status === "signIn"
        ? instance?.install?.signInCommand ?? null
        : null;
    return {
      id: engine.id,
      // The tutorial names the product, not a renamed or fixture instance.
      name: engine.name,
      status,
      command,
      ...(instance?.install?.docsUrl ? { docsUrl: instance.install.docsUrl } : {}),
    };
  });
}

export function anyEngineReady(rows: EngineRow[]): boolean {
  return rows.some((row) => row.status === "ready");
}
