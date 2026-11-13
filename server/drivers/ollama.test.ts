import { afterEach, describe, expect, it, vi } from "vitest";

import { recordEvents } from "../testing/events.ts";
import { DEFAULT_OLLAMA_URL, normalizeOllamaUrl, OllamaDriver, readOllamaModels } from "./ollama.ts";

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

const create = (config: Record<string, unknown> = {}) => OllamaDriver.create({
  instanceId: "ollama", displayName: "Ollama", enabled: true,
  config: OllamaDriver.decodeConfig(config), environment: {},
});

const TAGS = { models: [
  { name: "qwen2.5-coder:latest", model: "qwen2.5-coder:latest", details: { parameter_size: "7.6B" } },
  { name: "deepseek-r1:7b", model: "deepseek-r1:7b", details: { parameter_size: "7.6B" } },
  { name: "deepseek-r1:7b", model: "deepseek-r1:7b" },
] };

describe("Ollama, run directly", () => {
  it("normalizes its address and defaults to 127.0.0.1:11434", () => {
    expect(OllamaDriver.defaultConfig().url).toBe(DEFAULT_OLLAMA_URL);
    expect(normalizeOllamaUrl("http://192.168.1.5:11434/v1/")).toBe("http://192.168.1.5:11434");
    expect(normalizeOllamaUrl(" http://127.0.0.1:11434/api ")).toBe("http://127.0.0.1:11434");
    expect(() => normalizeOllamaUrl("ftp://x")).toThrow(/http/);
    expect(() => normalizeOllamaUrl("http://user:pw@host:11434")).toThrow();
  });

  it("lists the models this Ollama has pulled, from /api/tags", async () => {
    const fetcher = vi.fn(async () => Response.json(TAGS));
    const catalog = await readOllamaModels(DEFAULT_OLLAMA_URL, fetcher as unknown as typeof fetch);
    expect(fetcher).toHaveBeenCalledWith(`${DEFAULT_OLLAMA_URL}/api/tags`, expect.anything());
    expect(catalog.options.map((o) => o.id)).toEqual(["deepseek-r1:7b", "qwen2.5-coder:latest"]);
    expect(catalog.options.every((o) => o.custom)).toBe(true);
    expect(catalog.options[1]!.label).toBe("qwen2.5-coder:latest · 7.6B");
  });

  it("says Ollama is not running instead of pretending to have models", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("fetch failed"); }));
    const instance = await create();
    expect(instance.models.options).toEqual([]);
    expect(await instance.snapshot()).toMatchObject({ state: "unavailable", reason: expect.stringContaining("not running at 127.0.0.1:11434") });
    await instance.dispose();
  });

  it("runs a turn against Ollama's /v1/chat/completions with no key and no CLI", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      if (String(url).endsWith("/api/tags")) return Response.json(TAGS);
      return new Response(
        'data: {"choices":[{"delta":{"content":"Hi from"}}]}\n\n' +
        'data: {"choices":[{"delta":{"content":" Ollama"},"finish_reason":"stop"}],"usage":{"prompt_tokens":9,"completion_tokens":3}}\n\ndata: [DONE]\n\n',
        { headers: { "content-type": "text/event-stream" } },
      );
    }));
    const instance = await create();
    expect(await instance.snapshot()).toMatchObject({ state: "available", authenticated: true });
    expect(instance.models.default).toBe("deepseek-r1:7b");
    const recorder = recordEvents(instance.adapter);
    await instance.adapter.sendTurn({ threadId: "chat", text: "hello", model: "qwen2.5-coder:latest" });
    const completed = await recorder.until((event) => event.type === "turn.completed");
    expect(completed).toMatchObject({ ok: true, usage: { input: 9, output: 3 } });
    const turn = calls.find((call) => call.url.endsWith("/chat/completions"))!;
    expect(turn.url).toBe("http://127.0.0.1:11434/v1/chat/completions");
    expect(new Headers(turn.init?.headers).get("authorization")).toBeNull();
    expect(JSON.parse(String(turn.init?.body))).toMatchObject({ model: "qwen2.5-coder:latest", stream: true, messages: [{ role: "user", content: "hello" }] });
    // ASTER's own tool loop rides along (the ask-the-person tool at least)
    expect(Array.isArray(JSON.parse(String(turn.init?.body)).tools)).toBe(true);
    recorder.stop();
    await instance.dispose();
  });

  it("is a custom-access engine with no CLI to install or sign in to", () => {
    expect(OllamaDriver.metadata.access).toBe("custom");
    expect(OllamaDriver.install?.signInCommand).toBeUndefined();
  });
});
