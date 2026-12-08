import { describe, expect, it, vi } from "vitest";

import { DEV_MODE_KEY, engineLabel, isDevModeGesture, readDevMode, toggleDevMode } from "./dev-overlay";

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
    data,
  };
}

describe("Dev Mode overlay switch", () => {
  it("Option + Cmd is the gesture, and Alt + Ctrl off a Mac", () => {
    expect(isDevModeGesture({ altKey: true, metaKey: true })).toBe(true);
    expect(isDevModeGesture({ altKey: true, metaKey: false })).toBe(false);
    expect(isDevModeGesture({ altKey: false, metaKey: true })).toBe(false);
    expect(isDevModeGesture({ altKey: true, metaKey: false, ctrlKey: true }, "win32")).toBe(true);
    expect(isDevModeGesture({ altKey: true, metaKey: false, ctrlKey: true }, "linux")).toBe(true);
    expect(isDevModeGesture({ altKey: true, metaKey: false, ctrlKey: true }, "darwin")).toBe(false);
    expect(isDevModeGesture({ altKey: false, metaKey: false, ctrlKey: true }, "win32")).toBe(false);
  });

  it("toggles a per-device flag and tells every mounted component", () => {
    const storage = memoryStorage();
    const heard = vi.fn();
    // the window's event target (Node has none of its own)
    const target = new EventTarget();
    vi.stubGlobal("addEventListener", target.addEventListener.bind(target));
    vi.stubGlobal("removeEventListener", target.removeEventListener.bind(target));
    vi.stubGlobal("dispatchEvent", target.dispatchEvent.bind(target));
    globalThis.addEventListener("aster:dev-mode-changed", heard);
    expect(readDevMode(storage)).toBe(false);
    expect(toggleDevMode(storage)).toBe(true);
    expect(storage.data.get(DEV_MODE_KEY)).toBe("1");
    expect(readDevMode(storage)).toBe(true);
    expect(toggleDevMode(storage)).toBe(false);
    expect(storage.data.has(DEV_MODE_KEY)).toBe(false);
    globalThis.removeEventListener("aster:dev-mode-changed", heard);
    expect(heard).toHaveBeenCalledTimes(2);
    vi.unstubAllGlobals();
  });

  it("labels a reply with engine, model, effort and turn time", () => {
    expect(engineLabel(undefined)).toBeNull();
    expect(engineLabel({ instanceId: "kiro", driver: "kiroAgent", model: "auto" })).toBe("kiro • auto");
    expect(engineLabel({ instanceId: "claude", driver: "claudeAgent", model: "claude-sonnet-5", effort: "high", latencyMs: 640 }))
      .toBe("claude • claude-sonnet-5 • high • 640ms");
    expect(engineLabel({ instanceId: "ollama", driver: "ollama", model: "qwen3:14b", latencyMs: 1830 })).toBe("ollama • qwen3:14b • 1.8s");
    expect(engineLabel({ instanceId: "", driver: "codex" })).toBe("codex");
  });
});
