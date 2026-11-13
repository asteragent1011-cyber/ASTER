import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import type { ChildProcess } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RetellBridge } from "./bridge.ts";
import { latestUtterance, RetellLlmSession, spokenText, type VoiceAnswerer } from "./session.ts";

const dirs: string[] = [];
const bridges: RetellBridge[] = [];
afterEach(async () => {
  await Promise.all(bridges.splice(0).map((bridge) => bridge.close()));
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  vi.useRealTimers();
});

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("speech-ready text", () => {
  it("drops markdown, code, tables, links and list markers", () => {
    expect(spokenText("**It's 18°C** in _Hyderabad_.")).toBe("It's 18°C in Hyderabad.");
    expect(spokenText("## Weather\n- Sunny\n- 18°C").trim()).toBe("Weather Sunny 18°C");
    expect(spokenText("See [the forecast](https://example.com) now")).toBe("See the forecast now");
    expect(spokenText("Run ```rm -rf /``` then `ls`")).toBe("Run then ls");
    expect(spokenText("| a | b |\n| 1 | 2 |\nDone.").trim()).toBe("Done.");
  });

  it("answers the caller's latest words, after the agent last spoke", () => {
    expect(latestUtterance([
      { role: "agent", content: "Hi" }, { role: "user", content: "what's the" }, { role: "user", content: "weather?" },
    ])).toBe("what's the weather?");
    expect(latestUtterance([{ role: "user", content: "old" }, { role: "agent", content: "ok" }])).toBe("");
    expect(latestUtterance("junk")).toBe("");
  });
});

function session(answer: VoiceAnswerer["answer"], fillerAfterMs = 50) {
  const sent: Array<Record<string, unknown>> = [];
  const s = new RetellLlmSession({ send: (m) => sent.push(m), answerer: { answer }, greeting: "Hi, it's Koda.", fillerAfterMs });
  return { s, sent };
}

describe("Retell custom-LLM protocol", () => {
  it("configures keep-alive, greets, and answers pings", () => {
    const { s, sent } = session(async () => {});
    s.open();
    s.receive(JSON.stringify({ interaction_type: "ping_pong", timestamp: 42 }));
    expect(sent).toEqual([
      { response_type: "config", config: { auto_reconnect: true, call_details: false } },
      { response_type: "response", response_id: 0, content: "Hi, it's Koda.", content_complete: true },
      { response_type: "ping_pong", timestamp: 42 },
    ]);
  });

  it("streams the bot's reply sentence by sentence, spoken-friendly, then completes", async () => {
    const { s, sent } = session(async (utterance, _signal, onText) => {
      expect(utterance).toBe("weather in Hyderabad?");
      onText("It's **31°C** and sun");
      onText("ny in Hyderabad. Light");
      onText(" wind tonight.");
    });
    s.receive(JSON.stringify({ interaction_type: "response_required", response_id: 3, transcript: [{ role: "user", content: "weather in Hyderabad?" }] }));
    await tick();
    const replies = sent.filter((m) => m.response_id === 3);
    expect(replies.map((m) => m.content).join("")).toBe("It's 31°C and sunny in Hyderabad. Light wind tonight. ");
    expect(replies.at(-1)).toMatchObject({ content_complete: true });
    expect(replies.slice(0, -1).every((m) => m.content_complete === false)).toBe(true);
  });

  it("says a short filler when the bot is slow, so the line is never silent", async () => {
    let release!: () => void;
    const { s, sent } = session((_u, _s, onText) => new Promise<void>((done) => { release = () => { onText("Done."); done(); }; }), 20);
    s.receive(JSON.stringify({ interaction_type: "response_required", response_id: 1, transcript: [{ role: "user", content: "hi" }] }));
    await new Promise((r) => setTimeout(r, 40));
    expect(sent[0]).toMatchObject({ response_id: 1, content: "One moment. ", content_complete: false });
    release();
    await tick();
    expect(sent.at(-1)).toMatchObject({ response_id: 1, content_complete: true });
  });

  it("drops an answer the moment the caller says something new", async () => {
    const signals: AbortSignal[] = [];
    const { s, sent } = session((utterance, signal, onText) => new Promise<void>((done) => {
      signals.push(signal);
      if (utterance === "second") { onText("Second answer."); done(); return; }
      signal.addEventListener("abort", () => { onText("Stale answer."); done(); });
    }));
    s.receive(JSON.stringify({ interaction_type: "response_required", response_id: 1, transcript: [{ role: "user", content: "first" }] }));
    s.receive(JSON.stringify({ interaction_type: "response_required", response_id: 2, transcript: [{ role: "user", content: "second" }] }));
    await tick();
    expect(signals[0]!.aborted).toBe(true);
    expect(sent.filter((m) => m.response_id === 1)).toEqual([]);
    expect(sent.filter((m) => m.response_id === 2).map((m) => m.content).join("")).toBe("Second answer. ");
  });

  it("keeps a reply phone-length; the rest stays in the chat", async () => {
    const { s, sent } = session(async (_u, signal, onText) => {
      for (let i = 0; i < 40 && !signal.aborted; i++) onText(`This is sentence number ${i} of a long answer. `);
    });
    s.receive(JSON.stringify({ interaction_type: "response_required", response_id: 5, transcript: [{ role: "user", content: "tell me everything" }] }));
    await tick();
    const spoken = sent.filter((m) => m.response_id === 5).map((m) => m.content).join("");
    expect(spoken.length).toBeLessThanOrEqual(440);
    expect(sent.at(-1)).toMatchObject({ content_complete: true });
  });

  it("apologizes instead of going quiet when the turn fails, and nudges a silent caller", async () => {
    const { s, sent } = session(async () => { throw new Error("engine down"); });
    s.receive(JSON.stringify({ interaction_type: "response_required", response_id: 7, transcript: [{ role: "user", content: "hello?" }] }));
    await tick();
    expect(sent.at(-1)).toMatchObject({ response_id: 7, content_complete: true, content: expect.stringContaining("couldn't") });
    s.receive(JSON.stringify({ interaction_type: "reminder_required", response_id: 8, transcript: [] }));
    expect(sent.at(-1)).toMatchObject({ response_id: 8, content: "Are you still there?", content_complete: true });
  });
});

/** A cloudflared stand-in that prints a quick-tunnel address. */
function fakeTunnel(url = "https://quick-test-abc.trycloudflare.com") {
  return () => {
    const child = new EventEmitter() as ChildProcess;
    const stderr = new PassThrough();
    Object.assign(child, { stdout: new PassThrough(), stderr, kill: vi.fn(() => { child.emit("exit", 0); return true; }) });
    setTimeout(() => stderr.write(`INF |  ${url}  |\n`), 5);
    return child;
  };
}

function retellApi() {
  const calls: Array<{ method: string; url: string; body: any }> = [];
  const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
    calls.push({ method: init?.method ?? "GET", url: String(url), body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (String(url).includes("/get-agent/")) return Response.json({ agent_id: "agent_user", voice_id: "voice-1" });
    if (String(url).endsWith("/create-agent")) return Response.json({ agent_id: "agent_bridge" });
    if (String(url).includes("/update-agent/")) return Response.json({ agent_id: "agent_bridge" });
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  return { calls, fetchImpl };
}

describe("the call bridge", () => {
  it("creates its own agent (copying the voice), never touching the person's agent, and re-points it when the tunnel changes", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "aster-retell-bridge-"));
    dirs.push(dataDir);
    const api = retellApi();
    let url = "https://quick-one.trycloudflare.com";
    const bridge = new RetellBridge({
      dataDir, apiKey: () => "key_test", sourceAgentId: () => "agent_user", cloudflared: () => "/bin/cloudflared",
      answererFor: () => ({ answer: async () => {} }), fetch: api.fetchImpl, spawnTunnel: () => fakeTunnel(url)(), resolvesPublicly: async () => true, log: () => {},
    });
    bridges.push(bridge);
    expect(await bridge.ensureAgent()).toBe("agent_bridge");
    expect(api.calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual(["GET /get-agent/agent_user", "POST /create-agent"]);
    expect(api.calls[1]!.body).toMatchObject({ voice_id: "voice-1", response_engine: { type: "custom-llm", llm_websocket_url: expect.stringMatching(/^wss:\/\/quick-one\.trycloudflare\.com\/retell\/[A-Za-z0-9_-]{20,}$/) } });
    expect(api.calls.some((c) => c.url.includes("/update-agent/agent_user"))).toBe(false);
    const stored = JSON.parse(readFileSync(join(dataDir, "retell-bridge.json"), "utf8"));
    expect(stored).toMatchObject({ agentId: "agent_bridge", sourceAgentId: "agent_user", voiceId: "voice-1" });
    // same tunnel: no Retell calls
    expect(await bridge.ensureAgent()).toBe("agent_bridge");
    expect(api.calls).toHaveLength(2);
    // a new tunnel address (after a restart) re-points the bridge agent only
    await bridge.close();
    url = "https://quick-two.trycloudflare.com";
    expect(await bridge.ensureAgent()).toBe("agent_bridge");
    expect(api.calls.at(-1)).toMatchObject({ method: "PATCH", url: "https://api.retellai.com/update-agent/agent_bridge" });
  });

  it("serves the call socket only for a registered call id with the secret, and speaks the bot's reply", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "aster-retell-bridge-"));
    dirs.push(dataDir);
    const api = retellApi();
    const answered: string[] = [];
    const bridge = new RetellBridge({
      dataDir, apiKey: () => "key_test", sourceAgentId: () => "agent_user", cloudflared: () => "/bin/cloudflared",
      answererFor: (call) => ({ answer: async (utterance, _signal, onText) => { answered.push(`${call.botId}:${utterance}`); onText("It is sunny."); } }),
      greetingFor: () => "Hi.",
      fetch: api.fetchImpl, spawnTunnel: () => fakeTunnel()(), resolvesPublicly: async () => true, log: () => {},
    });
    bridges.push(bridge);
    await bridge.ensureAgent();
    const base = bridge.socketBase()!;
    const secretPath = new URL(base.replace("wss:", "https:")).pathname;
    const port = (bridge as unknown as { port: number }).port;
    const local = (path: string) => `ws://127.0.0.1:${port}${path}`;

    // an unregistered call id, or a wrong secret, is refused
    for (const path of [`${secretPath}/call_unknown`, "/retell/wrong-secret/call_1"]) {
      await expect(new Promise((resolve, reject) => {
        const ws = new WebSocket(local(path));
        ws.onopen = () => reject(new Error(`opened ${path}`));
        ws.onerror = () => resolve("refused");
      })).resolves.toBe("refused");
    }

    bridge.registerCall("call_1", { botId: "bot-1" });
    const messages = await new Promise<Array<Record<string, unknown>>>((resolve, reject) => {
      const got: Array<Record<string, unknown>> = [];
      const ws = new WebSocket(local(`${secretPath}/call_1`));
      ws.onerror = () => reject(new Error("socket failed"));
      ws.onmessage = (event) => {
        const message = JSON.parse(String(event.data));
        got.push(message);
        if (message.response_type === "response" && message.response_id === 0) {
          ws.send(JSON.stringify({ interaction_type: "response_required", response_id: 1, transcript: [{ role: "user", content: "weather?" }] }));
        }
        if (message.response_id === 1 && message.content_complete) {
          ws.close();
          resolve(got);
        }
      };
    });
    expect(messages[0]).toMatchObject({ response_type: "config" });
    expect(messages[1]).toMatchObject({ response_id: 0, content: "Hi." });
    expect(messages.filter((m) => m.response_id === 1).map((m) => m.content).join("")).toBe("It is sunny. ");
    expect(answered).toEqual(["bot-1:weather?"]);
  });

  it("refuses to start without cloudflared, so the call falls back to Retell's agent", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "aster-retell-bridge-"));
    dirs.push(dataDir);
    const bridge = new RetellBridge({
      dataDir, apiKey: () => "k", sourceAgentId: () => "agent_user", cloudflared: () => null,
      answererFor: () => ({ answer: async () => {} }), fetch: retellApi().fetchImpl, log: () => {},
    });
    bridges.push(bridge);
    await expect(bridge.ensureAgent()).rejects.toThrow(/cloudflared is not available/);
  });
});

describe("phone-call turns", () => {
  it("never run above Auto approval, so no card can leave a caller in silence", () => {
    const source = readFileSync(new URL("../index.ts", import.meta.url), "utf8");
    expect(source).toMatch(/if \(voiceCallThreads\.has\(threadId\)\) \{\s*return supportsApprovalMode\(bot\.modelSelection, "auto"\) \? "auto" : "ask";/);
    // the cap is checked before the bot's own level (which may be Full)
    expect(source.indexOf("voiceCallThreads.has(threadId)")).toBeLessThan(source.indexOf("approvalModeForOrigin(approvalModeFor(bot)"));
    // and the tunnel never outlives the server
    expect(source).toMatch(/void retellBridge\.close\(\);/);
  });

  it("waits for the tunnel name to resolve publicly before handing it to Retell", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "aster-retell-bridge-"));
    dirs.push(dataDir);
    let checks = 0;
    const bridge = new RetellBridge({
      dataDir, apiKey: () => "k", sourceAgentId: () => "agent_user", cloudflared: () => "/bin/cloudflared",
      answererFor: () => ({ answer: async () => {} }), fetch: retellApi().fetchImpl, spawnTunnel: () => fakeTunnel()(),
      resolvesPublicly: async () => ++checks >= 2, log: () => {},
    });
    bridges.push(bridge);
    expect(await bridge.ensureAgent()).toBe("agent_bridge");
    expect(checks).toBe(2);
  });
});
