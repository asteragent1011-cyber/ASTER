// The "Dev Mode" overlay: a hidden, per-device switch (Option + Cmd + click
// the account pill at the bottom of the sidebar; Alt + Ctrl + click on
// Windows and Linux) that shows which engine,
// model and effort wrote each reply, and how long the turn took. Off by
// default; stored only in this window's localStorage, so it never changes
// anything for the bot. Not the same as lib/dev-mode.ts, which means "running
// from source" and is not a setting.
import { useEffect, useState } from "react";

import type { WireMessage } from "../../shared/wire";
import { hostPlatform, type HostPlatform } from "./host-platform";

export const DEV_MODE_KEY = "aster.devMode";
const CHANGED = "aster:dev-mode-changed";

export function readDevMode(storage: Pick<Storage, "getItem"> | undefined = globalThis.localStorage): boolean {
  try {
    return storage?.getItem(DEV_MODE_KEY) === "1";
  } catch {
    return false;
  }
}

/** Flip Dev Mode and tell every mounted component. Returns the new value. */
export function toggleDevMode(storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> | undefined = globalThis.localStorage): boolean {
  const next = !readDevMode(storage);
  try {
    if (next) storage?.setItem(DEV_MODE_KEY, "1");
    else storage?.removeItem(DEV_MODE_KEY);
  } catch {
    // storage unavailable: the switch lasts for this page only
  }
  globalThis.dispatchEvent?.(new CustomEvent(CHANGED, { detail: next }));
  return next;
}

/** The hidden gesture: Option + Cmd (Alt + Meta) held while clicking. */
/** Option + Command + click on a Mac. Elsewhere the Command key is the
 * Windows/Super key, whose combinations the OS keeps for itself, so Alt +
 * Ctrl + click works there too. (Ctrl + click on a Mac is a right click.) */
export function isDevModeGesture(
  event: { altKey: boolean; metaKey: boolean; ctrlKey?: boolean },
  platform: HostPlatform = hostPlatform(),
): boolean {
  if (!event.altKey) return false;
  return event.metaKey || (platform !== "darwin" && event.ctrlKey === true);
}

export function useDevMode(): boolean {
  const [on, setOn] = useState(() => readDevMode());
  useEffect(() => {
    const changed = (event: Event) => setOn(Boolean((event as CustomEvent<boolean>).detail));
    const storage = (event: StorageEvent) => { if (event.key === DEV_MODE_KEY) setOn(readDevMode()); };
    globalThis.addEventListener?.(CHANGED, changed);
    globalThis.addEventListener?.("storage", storage);
    return () => {
      globalThis.removeEventListener?.(CHANGED, changed);
      globalThis.removeEventListener?.("storage", storage);
    };
  }, []);
  return on;
}

/** "ollama • qwen3:14b • high • 1.8s" — the instance id (or driver) first. */
export function engineLabel(engine: WireMessage["engine"]): string | null {
  if (!engine) return null;
  const parts = [engine.instanceId || engine.driver];
  if (engine.model) parts.push(engine.model);
  if (engine.effort) parts.push(engine.effort);
  if (typeof engine.latencyMs === "number" && Number.isFinite(engine.latencyMs)) {
    parts.push(engine.latencyMs < 1000 ? `${Math.round(engine.latencyMs)}ms` : `${(engine.latencyMs / 1000).toFixed(1)}s`);
  }
  return parts.join(" • ");
}
