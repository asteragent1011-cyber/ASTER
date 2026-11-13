// Ollama, run directly: ASTER talks to the local Ollama server's
// OpenAI-compatible /v1/chat/completions itself (openai-chat.ts, with
// ASTER's own MCP tool loop, memory and approval cards). No Claude Code,
// Codex or Antigravity process is involved, and no sign-in or key is needed.
//
// The model list is whatever this Ollama has pulled (GET /api/tags), read
// live; when the server is not running the engine says so instead of
// pretending to have models.
import type { ModelCatalog, ProviderDriver, ProviderSnapshot } from "../contracts.ts";
import { createOpenAIChatRuntime } from "./openai-chat.ts";

const DRIVER_KIND = "ollama";
export const DEFAULT_OLLAMA_URL = "http://127.0.0.1:11434";
const EMPTY: ModelCatalog = { default: "", options: [] };

export interface OllamaConfig {
  /** The Ollama server root, e.g. http://127.0.0.1:11434 (no /v1). */
  url: string;
  tools?: boolean;
}

/** Root URL of an Ollama server: http(s), no credentials, no query. A
 * trailing /v1 or /api is accepted and dropped. */
export function normalizeOllamaUrl(value: unknown): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) return DEFAULT_OLLAMA_URL;
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    throw new Error("Ollama address must be a URL such as http://127.0.0.1:11434");
  }
  if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error("Ollama address must be a plain http(s) URL such as http://127.0.0.1:11434");
  }
  const path = parsed.pathname.replace(/\/+$/, "").replace(/\/(?:v1|api)$/, "");
  return `${parsed.origin}${path}`;
}

export function decodeOllamaConfig(raw: unknown): OllamaConfig {
  const config = (raw ?? {}) as Record<string, unknown>;
  if (config.tools !== undefined && typeof config.tools !== "boolean") throw new Error("tools must be a boolean");
  return {
    url: normalizeOllamaUrl(config.url ?? process.env.OLLAMA_HOST_URL),
    ...(config.tools !== undefined ? { tools: config.tools as boolean } : {}),
  };
}

interface OllamaTag {
  name?: unknown;
  model?: unknown;
  details?: { parameter_size?: unknown; family?: unknown };
}

/** The installed models, from GET /api/tags. Throws when Ollama is not
 * reachable so callers can keep the last good list. */
export async function readOllamaModels(url: string, fetchImpl: typeof fetch = fetch, timeoutMs = 4_000): Promise<ModelCatalog> {
  const response = await fetchImpl(`${url}/api/tags`, { signal: AbortSignal.timeout(timeoutMs), redirect: "error" });
  if (!response.ok) throw new Error(`Ollama answered HTTP ${response.status}`);
  const body = await response.json() as { models?: OllamaTag[] };
  const seen = new Set<string>();
  const options = (Array.isArray(body.models) ? body.models : []).flatMap((tag) => {
    const id = typeof tag.model === "string" && tag.model ? tag.model : typeof tag.name === "string" ? tag.name : "";
    if (!id || seen.has(id) || id.length > 200) return [];
    seen.add(id);
    const size = typeof tag.details?.parameter_size === "string" ? tag.details.parameter_size : "";
    // custom: Ollama is a custom-access engine, so the picker lists these in
    // its model pane directly (no "back to cloud models").
    return [{ id, label: size ? `${id} · ${size}` : id, custom: true as const }];
  }).sort((a, b) => a.id.localeCompare(b.id));
  return { default: options[0]?.id ?? "", options };
}

function displayHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export const OllamaDriver: ProviderDriver<OllamaConfig> = {
  driverKind: DRIVER_KIND,
  metadata: { displayName: "Ollama", supportsMultipleInstances: true, access: "custom" },
  models: EMPTY,
  install: {
    docsUrl: "https://ollama.com/download",
    command: {
      darwin: "brew install ollama && ollama serve",
      linux: "curl -fsSL https://ollama.com/install.sh | sh",
      win32: "winget install Ollama.Ollama",
    },
  },
  decodeConfig: decodeOllamaConfig,
  defaultConfig: () => decodeOllamaConfig({}),

  async create(input) {
    const url = input.config.url;
    let models: ModelCatalog = EMPTY;
    let reachable = false;
    let problem = "";
    const refreshModels = async () => {
      try {
        models = await readOllamaModels(url);
        reachable = true;
        problem = "";
      } catch (error) {
        // keep the last good list; say why it is stale
        reachable = false;
        problem = (error as Error).name === "TimeoutError" || /fetch failed|ECONNREFUSED/i.test(String((error as Error).message ?? error))
          ? `Ollama is not running at ${displayHost(url)} — start it (ollama serve), then refresh`
          : `Ollama at ${displayHost(url)} could not list models: ${(error as Error).message}`;
      }
    };
    await refreshModels();

    const snapshot = async (): Promise<ProviderSnapshot> => {
      await refreshModels();
      if (!reachable) return { state: "unavailable", reason: problem };
      if (!models.options.length) {
        return { state: "available", authenticated: true, version: null, warning: {
          title: "No models in Ollama yet",
          message: "Pull one in a terminal, e.g. `ollama pull qwen2.5-coder`, then refresh.",
        } };
      }
      return { state: "available", authenticated: true, version: null };
    };

    return createOpenAIChatRuntime({
      input,
      driverKind: DRIVER_KIND,
      apiKey: "",
      keyless: true,
      apiUrl: `${url}/v1`,
      tools: input.config.tools,
      models: () => models,
      refreshModels,
      snapshot,
      requestBody: (model, messages, stream) => ({
        model,
        messages,
        stream,
        stream_options: stream ? { include_usage: true } : undefined,
      }),
      httpErrorLabel: "Ollama",
      missingKeyError: "Ollama needs no key",
      unavailableReason: `Ollama is not running at ${displayHost(url)}`,
      // local models can take a while to load into memory on the first turn
      timeoutMs: 600_000,
      reasoning: true,
      includeUsageInCompleted: true,
      noBodyError: "Ollama returned no response body",
      nativeLog: {
        source: "ollama.chat.completions",
        outgoing: (_turn, messages, model) => ({ model, messageCount: messages.length }),
        incoming: ({ text, usage }) => ({ textLength: text.length, usage }),
      },
    });
  },
};
