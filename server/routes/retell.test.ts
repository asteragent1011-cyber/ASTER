// The Retell route through the route table on a real HTTP server, with a
// stand-in for Retell's create-web-call endpoint.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";

import { parseConfigPatch, syncCredentialEnv, WORKSPACE_CREDENTIAL_ENV, type AppConfig } from "../config.ts";
import { json, readBody } from "../harness/http.ts";
import { requiredScope } from "../request-auth.ts";
import { createRetellRoutes, describeRetell, RETELL_CREATE_CALL_URL, retellVariables, type RetellRouteDeps } from "./retell.ts";
import type { RetellBridge } from "../retell-bridge/bridge.ts";
import { dispatchRoutes } from "./table.ts";

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
});

const KEY = "key_test_secret_value";
const AGENT = "agent_abc123";
type Upstream = (url: string, init: RequestInit) => Response | Promise<Response>;

async function serve(config: AppConfig, upstream: Upstream, extra: Partial<RetellRouteDeps> = {}) {
  const calls: Array<{ url: string; init: RequestInit; body: any }> = [];
  const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {}, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return upstream(String(url), init ?? {});
  }) as typeof fetch;
  const routes = [createRetellRoutes({ config: () => config, fetch: fakeFetch, ...extra })];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const handled = await dispatchRoutes(routes, {
      req, res, url, path: url.pathname, method: req.method ?? "GET",
      auth: { kind: "loopback", scopes: ["admin", "client"] }, json, readBody,
    });
    if (!handled) json(res, 404, { from: "inline routes" });
  });
  servers.push(server);
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (body: unknown = {}) => fetch(`${base}/api/retell/call`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { base, calls, post };
}

const created = () => new Response(JSON.stringify({
  call_id: "call_1", access_token: "token_1", transport: "gateway",
  ice_servers: [{ urls: "stun:stun.example:3478" }], expires_at: 1, agent_id: AGENT, extra_secret_field: "x",
}), { status: 201, headers: { "content-type": "application/json" } });

describe("describeRetell", () => {
  it("is configured only with a key and a well-formed agent id", () => {
    expect(describeRetell({})).toEqual({ configured: false, keySet: false, agentId: "", answerWith: "aster" });
    expect(describeRetell({ retell: { apiKey: KEY } })).toEqual({ configured: false, keySet: true, agentId: "", answerWith: "aster" });
    expect(describeRetell({ retell: { apiKey: KEY, agentId: "nope" } }).configured).toBe(false);
    expect(describeRetell({ retell: { apiKey: " ", agentId: AGENT } }).configured).toBe(false);
    expect(describeRetell({ retell: { apiKey: KEY, agentId: AGENT } })).toEqual({ configured: true, keySet: true, agentId: AGENT, answerWith: "aster" });
    expect(describeRetell({ retell: { apiKey: KEY, agentId: AGENT, answerWith: "retell" } }).answerWith).toBe("retell");
  });

  it("never reports the key itself", () => {
    expect(JSON.stringify(describeRetell({ retell: { apiKey: KEY, agentId: AGENT } }))).not.toContain(KEY);
  });
});

describe("retellVariables", () => {
  it("keeps short scalar values under safe names", () => {
    expect(retellVariables({ bot_name: "Koda", count: 2, ok: true, "bad-name": "x", nested: { a: 1 }, list: [1] }))
      .toEqual({ bot_name: "Koda", count: "2", ok: "true" });
    expect(retellVariables({ long: "a".repeat(500) })?.long).toHaveLength(200);
    expect(retellVariables(null)).toBeUndefined();
    expect(retellVariables(["a"])).toBeUndefined();
  });
});

describe("POST /api/retell/call", () => {
  it("is a setup error, with no Retell request, until a key and agent are saved", async () => {
    const { post, calls } = await serve({ retell: { apiKey: KEY } }, created);
    const res = await post();
    expect(res.status).toBe(409);
    expect(((await res.json()) as { code?: string; error?: string }).code).toBe("retell_not_configured");
    expect(calls).toHaveLength(0);
  });

  it("creates the call with the saved key and agent and answers only the client-safe fields", async () => {
    const { post, calls } = await serve({ retell: { apiKey: KEY, agentId: AGENT } }, created);
    const res = await post({ agent_id: "agent_attacker", variables: { bot_name: "Koda" }, metadata: { aster_bot_id: "b1" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json();
    expect(body).toEqual({ answeredBy: "retell", accessToken: "token_1", callId: "call_1", transport: "gateway", iceServers: [{ urls: "stun:stun.example:3478" }] });
    expect(JSON.stringify(body)).not.toContain(KEY);

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(RETELL_CREATE_CALL_URL);
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe(`Bearer ${KEY}`);
    // the page never picks the agent
    expect(calls[0]!.body).toEqual({
      agent_id: AGENT,
      retell_llm_dynamic_variables: { bot_name: "Koda" },
      metadata: { source: "aster", aster_bot_id: "b1" },
    });
  });

  it("reports a rejected key without passing Retell's status through as the session's", async () => {
    const { post } = await serve({ retell: { apiKey: KEY, agentId: AGENT } }, () => new Response(JSON.stringify({ message: "Unauthorized" }), { status: 401 }));
    const res = await post();
    expect(res.status).toBe(502);
    expect(((await res.json()) as { code?: string; error?: string }).code).toBe("retell_key_rejected");
  });

  it("relays Retell's own error message for a bad request", async () => {
    const { post } = await serve({ retell: { apiKey: KEY, agentId: AGENT } }, () => new Response(JSON.stringify({ status: "error", message: "Agent not found" }), { status: 404 }));
    const res = await post();
    expect(res.status).toBe(404);
    expect(((await res.json()) as { code?: string; error?: string }).error).toBe("Agent not found");
  });

  it("answers 502 when Retell cannot be reached or answers without a token", async () => {
    const down = await serve({ retell: { apiKey: KEY, agentId: AGENT } }, () => { throw new TypeError("fetch failed"); });
    expect((await down.post()).status).toBe(502);
    const odd = await serve({ retell: { apiKey: KEY, agentId: AGENT } }, () => new Response("{}", { status: 201 }));
    expect((await odd.post()).status).toBe(502);
  });

  it("rejects other methods and passes unrelated paths", async () => {
    const { base } = await serve({ retell: { apiKey: KEY, agentId: AGENT } }, created);
    expect((await fetch(`${base}/api/retell/call`)).status).toBe(405);
    expect(await (await fetch(`${base}/api/other`)).json()).toEqual({ from: "inline routes" });
  });

  it("is admin-scoped: a paired client session cannot spend Retell minutes", () => {
    expect(requiredScope("POST", "/api/retell/call")).toBe("admin");
  });
});

describe("retell config", () => {
  it("accepts a key and an agent id, and refuses a malformed agent id", () => {
    expect(parseConfigPatch({ retell: { apiKey: KEY, agentId: AGENT } })).toMatchObject({ retell: { apiKey: KEY, agentId: AGENT } });
    expect(parseConfigPatch({ retell: { agentId: "" } })).toMatchObject({ retell: { agentId: "" } });
    expect(() => parseConfigPatch({ retell: { agentId: "not-an-agent" } })).toThrow(/agent_/);
  });

  it("keeps the key out of spawned engines and follows a save into the env", () => {
    expect(WORKSPACE_CREDENTIAL_ENV).toContain("RETELL_API_KEY");
    const before = { key: process.env.RETELL_API_KEY, agent: process.env.RETELL_AGENT_ID };
    try {
      process.env.RETELL_API_KEY = "old";
      syncCredentialEnv({ retell: { apiKey: KEY, agentId: AGENT } });
      expect(process.env.RETELL_API_KEY).toBe(KEY);
      expect(process.env.RETELL_AGENT_ID).toBe(AGENT);
      syncCredentialEnv({ retell: { apiKey: "" } });
      expect(process.env.RETELL_API_KEY).toBeUndefined();
    } finally {
      if (before.key === undefined) delete process.env.RETELL_API_KEY; else process.env.RETELL_API_KEY = before.key;
      if (before.agent === undefined) delete process.env.RETELL_AGENT_ID; else process.env.RETELL_AGENT_ID = before.agent;
    }
  });
});

describe("POST /api/retell/call answered by the ASTER bot", () => {
  const config: AppConfig = { retell: { apiKey: KEY, agentId: AGENT } };
  const bridge = (agent: string | Error) => ({
    ensureAgent: vi.fn(async () => { if (agent instanceof Error) throw agent; return agent; }),
    registerCall: vi.fn(),
  });
  const metadata = { aster_bot_id: "bot-1", aster_thread_id: "thread-1" };

  it("calls the bridge agent's latest draft and admits only that call id", async () => {
    const fake = bridge("agent_bridge1");
    const { calls, post } = await serve(config, () => created(), { bridge: fake as unknown as RetellBridge, botExists: (id) => id === "bot-1" });
    const body = await (await post({ metadata })).json() as Record<string, unknown>;
    expect(body.answeredBy).toBe("aster");
    expect(calls[0]!.body).toMatchObject({ agent_id: "agent_bridge1", agent_version: "latest", metadata: { source: "aster", ...metadata } });
    expect(fake.registerCall).toHaveBeenCalledWith("call_1", { botId: "bot-1", fromThreadId: "thread-1" });
  });

  it("keeps Retell's own agent when set to, for unknown bots, or when the bridge cannot start", async () => {
    for (const [cfg, fake, botExists] of [
      [{ retell: { ...config.retell, answerWith: "retell" } } as AppConfig, bridge("agent_bridge1"), () => true],
      [config, bridge("agent_bridge1"), () => false],
    ] as const) {
      const { calls, post } = await serve(cfg, () => created(), { bridge: fake as unknown as RetellBridge, botExists });
      const body = await (await post({ metadata })).json() as Record<string, unknown>;
      expect(body.answeredBy).toBe("retell");
      expect(calls[0]!.body.agent_id).toBe(AGENT);
      expect(calls[0]!.body.agent_version).toBeUndefined();
      expect(fake.registerCall).not.toHaveBeenCalled();
    }
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const broken = bridge(new Error("cloudflared is not available on this computer"));
    const { calls, post } = await serve(config, () => created(), { bridge: broken as unknown as RetellBridge, botExists: () => true });
    const body = await (await post({ metadata })).json() as Record<string, unknown>;
    warn.mockRestore();
    expect(body).toMatchObject({ answeredBy: "retell", notice: expect.stringContaining("cloudflared is not available") });
    expect(calls[0]!.body.agent_id).toBe(AGENT);
    expect(JSON.stringify(body)).not.toContain(KEY);
  });

  it("accepts the answerWith setting in a config patch", () => {
    expect(parseConfigPatch({ retell: { answerWith: "retell" } })).toMatchObject({ retell: { answerWith: "retell" } });
    expect(() => parseConfigPatch({ retell: { answerWith: "someone" } })).toThrow();
  });
});
