import { describe, expect, it, vi } from "vitest";
import type { InstanceInfo } from "@/state/store";
import {
  anyEngineReady,
  engineRows,
  engineStatus,
  markTutorialCompleted,
  nextStep,
  openSetupTutorial,
  platformWords,
  previousStep,
  TUTORIAL_KEY,
  TUTORIAL_OPEN_EVENT,
  TUTORIAL_STEPS,
  tutorialCompleted,
  tutorialDue,
  tutorialKeyAction,
} from "./setup-tutorial";

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    values,
  };
}

function instance(instanceId: string, driverKind: string, snapshot: InstanceInfo["snapshot"], install?: InstanceInfo["install"]): InstanceInfo {
  return { instanceId, driverKind, displayName: instanceId, snapshot, models: { default: "", options: [] }, ...(install ? { install } : {}) } as InstanceInfo;
}

const ready = { configLoaded: true, welcomePending: false, welcomeOpen: false, tourOpen: false, settingsOpen: false, remoteClient: false, ownsComputer: true };

describe("setup tutorial persistence", () => {
  it("is not completed until aster.tutorialCompleted is \"true\"", () => {
    expect(TUTORIAL_KEY).toBe("aster.tutorialCompleted");
    expect(tutorialCompleted(memoryStorage())).toBe(false);
    expect(tutorialCompleted(memoryStorage({ [TUTORIAL_KEY]: "false" }))).toBe(false);
    expect(tutorialCompleted(memoryStorage({ [TUTORIAL_KEY]: "true" }))).toBe(true);
  });

  it("skip/finish writes the flag so the tutorial never opens itself again", () => {
    const storage = memoryStorage();
    markTutorialCompleted(storage);
    expect(storage.values.get(TUTORIAL_KEY)).toBe("true");
    expect(tutorialCompleted(storage)).toBe(true);
    expect(tutorialDue({ ...ready, completed: tutorialCompleted(storage) })).toBe(false);
  });

  it("survives storage that throws", () => {
    const broken = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); } };
    expect(tutorialCompleted(broken)).toBe(false);
    expect(() => markTutorialCompleted(broken)).not.toThrow();
  });

  it("replay is an event on window", () => {
    const target = new EventTarget();
    const heard = vi.fn();
    target.addEventListener(TUTORIAL_OPEN_EVENT, heard);
    openSetupTutorial(target);
    expect(heard).toHaveBeenCalledOnce();
  });
});

describe("when the tutorial opens itself", () => {
  it("opens once the config is in and nothing else is introducing the app", () => {
    expect(tutorialDue({ ...ready, completed: false })).toBe(true);
  });

  it("waits for the welcome flow, the guided tour and Settings", () => {
    expect(tutorialDue({ ...ready, completed: false, configLoaded: false })).toBe(false);
    expect(tutorialDue({ ...ready, completed: false, welcomePending: true })).toBe(false);
    expect(tutorialDue({ ...ready, completed: false, welcomeOpen: true })).toBe(false);
    expect(tutorialDue({ ...ready, completed: false, tourOpen: true })).toBe(false);
    expect(tutorialDue({ ...ready, completed: false, settingsOpen: true })).toBe(false);
  });

  it("never opens for remote clients or someone who does not own this computer", () => {
    expect(tutorialDue({ ...ready, completed: false, remoteClient: true })).toBe(false);
    expect(tutorialDue({ ...ready, completed: false, ownsComputer: false })).toBe(false);
  });
});

describe("tutorial steps", () => {
  it("has five steps in order, walkable both ways", () => {
    expect(TUTORIAL_STEPS).toEqual(["welcome", "engines", "bots", "profiles", "start"]);
    expect(nextStep("welcome")).toBe("engines");
    expect(nextStep("start")).toBeNull();
    expect(previousStep("welcome")).toBeNull();
    expect(previousStep("start")).toBe("profiles");
  });

  it("Escape skips; other keys do nothing", () => {
    expect(tutorialKeyAction("Escape")).toBe("skip");
    expect(tutorialKeyAction("Enter")).toBeNull();
  });
});

describe("engine live check", () => {
  const commandFor = (install: InstanceInfo["install"]) => install?.command?.darwin ?? null;

  it("reads ready / needs sign-in / missing from the instance snapshot", () => {
    expect(engineStatus(undefined)).toBe("missing");
    expect(engineStatus(instance("x", "x", { state: "unavailable" }))).toBe("missing");
    expect(engineStatus(instance("x", "x", { state: "available", authenticated: false }))).toBe("signIn");
    expect(engineStatus(instance("x", "x", { state: "available", authenticated: true }))).toBe("ready");
    expect(engineStatus(instance("x", "x", { state: "available" }))).toBe("ready");
  });

  it("lists Ollama, Claude Code, Codex and Kiro with the server's own commands", () => {
    const rows = engineRows([
      instance("ollama", "ollama", { state: "unavailable" }, { command: { darwin: "brew install ollama && ollama serve" } }),
      instance("claude", "claudeAgent", { state: "available", authenticated: true }),
      instance("codex", "codex", { state: "available", authenticated: false }, { signInCommand: "codex login" }),
    ], commandFor);
    expect(rows.map((row) => [row.id, row.status, row.command])).toEqual([
      ["ollama", "missing", "brew install ollama && ollama serve"],
      ["claude", "ready", null],
      ["codex", "signIn", "codex login"],
      ["kiro", "missing", null],
    ]);
    expect(anyEngineReady(rows)).toBe(true);
  });

  it("finds a renamed instance by its driver", () => {
    const rows = engineRows([instance("myKiro", "kiroAgent", { state: "available", authenticated: true })], commandFor);
    expect(rows.find((row) => row.id === "kiro")?.status).toBe("ready");
    expect(anyEngineReady(engineRows([], commandFor))).toBe(false);
  });
});

describe("platform words", () => {
  it("names the computer, its terminal and the Dev Mode shortcut per OS", () => {
    expect(platformWords("darwin")).toEqual({ device: "this Mac", terminal: "Terminal", shortcut: "Option ⌥ + Command ⌘" });
    expect(platformWords("win32")).toEqual({ device: "this PC", terminal: "PowerShell", shortcut: "Alt + Ctrl" });
    expect(platformWords("linux")).toEqual({ device: "this computer", terminal: "a terminal", shortcut: "Alt + Ctrl" });
  });
});
