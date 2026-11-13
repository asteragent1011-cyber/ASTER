// Retell AI voice calls: the chat header phone button talks to a Retell agent.
//
// POST /api/retell/call creates a Retell web call with the workspace's API key
// and agent, and answers only the call's short-lived access token plus the
// connection details the browser SDK's transport needs
// (src/lib/retell-call.ts). The key never reaches the renderer; the audio then
// runs directly between the window and Retell over WebRTC.
//
// The key and agent come from Settings → Connections (config.json, write-only
// key) or RETELL_API_KEY / RETELL_AGENT_ID, which win like every credential
// env var (server/config.ts loadConfig).
//
// Admin-scoped by default (server/request-auth.ts lists no client rule): each
// call spends minutes on the workspace's Retell account.
import type { AppConfig } from "../config.ts";
import type { RetellBridge } from "../retell-bridge/bridge.ts";
import { PASS, type RouteHandler } from "./table.ts";

export const RETELL_CREATE_CALL_URL = "https://api.retellai.com/v3/create-web-call";
const AGENT_ID = /^agent_[A-Za-z0-9]{1,64}$/;
/** Dynamic variables are short context strings for the agent's prompt. */
const MAX_VARIABLES = 16;
const MAX_VARIABLE_LENGTH = 200;
const UPSTREAM_TIMEOUT_MS = 15_000;

export interface RetellRouteDeps {
  /** Read per request so a Settings save takes effect without a restart. */
  config: () => AppConfig;
  fetch?: typeof fetch;
  /** When set (and answerWith is not "retell"), calls placed from a bot's chat
   * are answered by that bot's own turns through the call tunnel. */
  bridge?: RetellBridge;
  botExists?: (botId: string) => boolean;
}

export interface RetellStatus {
  /** An API key and an agent id are both saved: the phone button calls Retell. */
  configured: boolean;
  keySet: boolean;
  /** Not a secret: Settings shows which agent answers. */
  agentId: string;
  /** "aster": the bot answers (live tools); "retell": Retell's own LLM. */
  answerWith: "aster" | "retell";
}

export function describeRetell(cfg: AppConfig): RetellStatus {
  const keySet = Boolean(cfg.retell?.apiKey?.trim());
  const agentId = cfg.retell?.agentId?.trim() ?? "";
  return { configured: keySet && AGENT_ID.test(agentId), keySet, agentId, answerWith: cfg.retell?.answerWith ?? "aster" };
}

/** Only short string/number/boolean values, stringified: they become prompt
 * text on the Retell side. */
export function retellVariables(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const out: Record<string, string> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>).slice(0, MAX_VARIABLES)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(key)) continue;
    if (typeof raw !== "string" && typeof raw !== "number" && typeof raw !== "boolean") continue;
    out[key] = String(raw).slice(0, MAX_VARIABLE_LENGTH);
  }
  return Object.keys(out).length ? out : undefined;
}

/** Retell's own error text, never the rest of its body. */
function upstreamMessage(body: unknown): string {
  if (!body || typeof body !== "object") return "";
  const { message, error_message: errorMessage } = body as { message?: unknown; error_message?: unknown };
  const text = typeof message === "string" ? message : typeof errorMessage === "string" ? errorMessage : "";
  return text.slice(0, 300);
}

export function createRetellRoutes(deps: RetellRouteDeps): RouteHandler {
  const doFetch = deps.fetch ?? fetch;
  return async ({ req, res, path, method, json, readBody }) => {
    if (path !== "/api/retell/call") return PASS;
    if (method !== "POST") return json(res, 405, { error: "Method not allowed" });
    res.setHeader("cache-control", "no-store");

    const cfg = deps.config();
    const status = describeRetell(cfg);
    if (!status.configured) {
      return json(res, 409, {
        error: "Retell calls are not set up. Add a Retell API key and agent id in Settings → Connections.",
        code: "retell_not_configured",
      });
    }
    const body = await readBody(req, 16 * 1024);
    if (body !== null && body !== undefined && (typeof body !== "object" || Array.isArray(body))) {
      return json(res, 400, { error: "Invalid request body." });
    }
    // The agent is the workspace's choice, never the page's.
    const variables = retellVariables(body?.variables);
    const metadata = retellVariables(body?.metadata);

    // The bot answers through the call tunnel when it can; any failure there
    // falls back to Retell's own agent rather than failing the call.
    const botId = metadata?.aster_bot_id;
    let agentId = status.agentId;
    let answeredBy: "aster" | "retell" = "retell";
    let bridgeNotice: string | undefined;
    if (deps.bridge && status.answerWith === "aster" && botId && deps.botExists?.(botId)) {
      try {
        agentId = await deps.bridge.ensureAgent();
        answeredBy = "aster";
      } catch (error) {
        bridgeNotice = error instanceof Error ? error.message : String(error);
        console.warn(`[Retell] answering with Retell's own agent: ${bridgeNotice}`);
      }
    }

    let upstream: Response;
    try {
      upstream = await doFetch(RETELL_CREATE_CALL_URL, {
        method: "POST",
        headers: { authorization: `Bearer ${cfg.retell!.apiKey!.trim()}`, "content-type": "application/json" },
        body: JSON.stringify({
          agent_id: agentId,
          // the bridge agent's socket address changes with the tunnel: use the draft it was just updated in
          ...(answeredBy === "aster" ? { agent_version: "latest" } : {}),
          ...(variables ? { retell_llm_dynamic_variables: variables } : {}),
          metadata: { source: "aster", ...metadata },
        }),
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });
    } catch (error) {
      const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
      console.warn(`[Retell] create-web-call ${timedOut ? "timed out" : "failed"}:`, error instanceof Error ? error.message : String(error));
      return json(res, 502, { error: timedOut ? "Retell did not answer in time." : "Retell is temporarily unreachable." });
    }
    const result = await upstream.json().catch(() => null) as Record<string, unknown> | null;
    if (upstream.status === 401 || upstream.status === 403) {
      // the workspace key, not this request's session
      console.warn(`[Retell] create-web-call rejected the saved API key (${upstream.status})`);
      return json(res, 502, { error: "Retell rejected the saved API key.", code: "retell_key_rejected" });
    }
    if (!upstream.ok || typeof result?.access_token !== "string") {
      const detail = upstreamMessage(result) || "Retell could not create a call.";
      console.warn(`[Retell] create-web-call failed (${upstream.status}): ${detail}`);
      return json(res, upstream.ok || upstream.status >= 500 ? 502 : upstream.status, { error: detail });
    }
    if (answeredBy === "aster" && typeof result.call_id === "string" && botId) {
      deps.bridge!.registerCall(result.call_id, { botId, ...(metadata?.aster_thread_id ? { fromThreadId: metadata.aster_thread_id } : {}) });
    }
    return json(res, 200, {
      answeredBy,
      ...(bridgeNotice ? { notice: `Answering with your Retell agent (ASTER could not take the call: ${bridgeNotice})` } : {}),
      accessToken: result.access_token,
      ...(typeof result.call_id === "string" ? { callId: result.call_id } : {}),
      ...(result.transport === "gateway" || result.transport === "livekit" ? { transport: result.transport } : {}),
      ...(typeof result.url === "string" ? { url: result.url } : {}),
      ...(Array.isArray(result.ice_servers) ? { iceServers: result.ice_servers } : {}),
    });
  };
}
