import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { InstanceInfo } from "@/state/store";
import { configuredModelInstances, splitEngineRail } from "@/lib/engine-rail";
import { directLocalEngine } from "./ModelPicker";
import { ollamaStatus } from "./OllamaSettings";
import { ProviderMark } from "./ProviderIcons";

const claude: InstanceInfo = {
  instanceId: "claude", driverKind: "claudeAgent", displayName: "Claude", access: "subscription",
  snapshot: { state: "available", version: "2.1", authenticated: true },
  models: { default: "opus", options: [{ id: "opus", label: "Opus" }] },
};
const ollama = (state: "available" | "unavailable", ids: string[] = []): InstanceInfo => ({
  instanceId: "ollama", driverKind: "ollama", displayName: "Ollama", access: "custom",
  snapshot: state === "available" ? { state, version: null, authenticated: true } : { state, reason: "Ollama is not running at 127.0.0.1:11434" },
  models: { default: ids[0] ?? "", options: ids.map((id) => ({ id, label: id, custom: true })) },
});
const kiro: InstanceInfo = {
  instanceId: "kiro", driverKind: "kiroAgent", displayName: "Kiro", access: "subscription",
  snapshot: { state: "available", version: "kiro-cli 2.40.0", authenticated: true },
  models: { default: "auto", options: [{ id: "auto", label: "Auto (Kiro picks)" }] },
};

describe("Ollama and Kiro on the model picker rail", () => {
  it("puts Ollama under Local and Kiro with the cloud engines", () => {
    const { subscription, custom } = splitEngineRail([claude, kiro, ollama("available", ["deepseek-r1:7b"])]);
    expect(subscription.map((i) => i.instanceId)).toEqual(["claude", "kiro"]);
    expect(custom.map((i) => i.instanceId)).toEqual(["ollama"]);
  });

  it("keeps Ollama on the rail while it is not running, so its pane can say why", () => {
    expect(configuredModelInstances([claude, ollama("unavailable")]).map((i) => i.instanceId)).toEqual(["claude", "ollama"]);
  });

  it("'Use a local model' opens Ollama directly instead of running local models through Claude", () => {
    const local = ollama("available", ["qwen2.5-coder:latest"]);
    expect(directLocalEngine([claude, local], claude)).toBe(local);
    expect(directLocalEngine([claude, local], local)).toBeNull();
    expect(directLocalEngine([claude], claude)).toBeNull();
  });

  it("draws its own marks for Ollama and Kiro", () => {
    for (const driverKind of ["ollama", "kiroAgent"]) {
      const html = renderToStaticMarkup(createElement(ProviderMark, { driverKind, size: 18 }));
      expect(html).toContain("<svg");
    }
  });

  it("states the Ollama connection plainly", () => {
    expect(ollamaStatus(ollama("unavailable"))).toEqual({ ok: false, text: "Ollama is not running at 127.0.0.1:11434" });
    expect(ollamaStatus(ollama("available", ["a", "b"])).ok).toBe(true);
    expect(ollamaStatus(ollama("available", ["a", "b"])).text).toContain("2 local models");
    expect(ollamaStatus(ollama("available")).text).toContain("no models yet");
  });
});
