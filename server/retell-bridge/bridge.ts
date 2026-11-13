// Retell → ASTER: lets the phone agent answer with a real bot turn (memory,
// web search, MCP tools) instead of Retell's own LLM.
//
// Retell's cloud must reach ASTER, which only listens on 127.0.0.1. So for a
// call ASTER:
//   1. opens a tiny local server that does one thing: Retell's custom-LLM
//      WebSocket at /retell/<secret>/<call_id> (nothing of ASTER's API);
//   2. exposes only that server through a Cloudflare quick tunnel
//      (cloudflared, bundled with the app), kept while the app runs;
//   3. keeps a separate "ASTER bridge" agent in the person's Retell account
//      (same voice as their agent, response engine = this socket), updated
//      when the tunnel address changes; their own agent is never modified;
//   4. accepts a socket only for a call id it created itself, with the
//      secret in the path, so a leaked tunnel address alone opens nothing.
//
// Calls run with approval at most "auto" (server/index.ts), so no approval
// card can leave the caller in silence; anything that needs one fails fast.
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { Resolver } from "node:dns/promises";
import { createServer, type Server } from "node:http";
import { join } from "node:path";

import { writeFileAtomic } from "../atomic.ts";
import { RetellLlmSession, type VoiceAnswerer } from "./session.ts";
import { acceptWebSocket } from "./websocket.ts";

const API = "https://api.retellai.com";
const TUNNEL_TIMEOUT_MS = 30_000;
const CALL_TTL_MS = 2 * 60 * 60_000;
const BRIDGE_FILE = "retell-bridge.json";
const TRYCLOUDFLARE = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/;

export interface BridgeCall {
  botId: string;
  /** The bot's conversation the call was placed from (for context only). */
  fromThreadId?: string;
}

export interface RetellBridgeDeps {
  dataDir: string;
  apiKey: () => string;
  /** The person's own agent, whose voice the bridge agent copies. */
  sourceAgentId: () => string;
  /** cloudflared binary, or null when none is available. */
  cloudflared: () => string | null;
  /** Answers one call: runs voice turns on the bot. */
  answererFor: (call: BridgeCall, callId: string) => VoiceAnswerer;
  greetingFor?: (call: BridgeCall) => string;
  fetch?: typeof fetch;
  spawnTunnel?: (binary: string, port: number) => ChildProcess;
  /** Whether public DNS (what Retell's cloud uses) already resolves a host. */
  resolvesPublicly?: (host: string) => Promise<boolean>;
  log?: (line: string) => void;
}

interface Stored {
  agentId?: string;
  sourceAgentId?: string;
  voiceId?: string;
  llmUrl?: string;
}

export class RetellBridge {
  private readonly deps: RetellBridgeDeps;
  private readonly doFetch: typeof fetch;
  private readonly log: (line: string) => void;
  private readonly secret = randomBytes(24).toString("base64url");
  private readonly calls = new Map<string, BridgeCall & { expires: number }>();
  private server: Server | null = null;
  private port = 0;
  private tunnel: ChildProcess | null = null;
  private publicUrl: string | null = null;
  private starting: Promise<string> | null = null;
  private readonly sockets = new Set<import("node:stream").Duplex>();

  constructor(deps: RetellBridgeDeps) {
    this.deps = deps;
    this.doFetch = deps.fetch ?? fetch;
    this.log = deps.log ?? ((line) => console.log(line));
  }

  /** The WebSocket base Retell should call (without the call id). */
  socketBase(): string | null {
    return this.publicUrl ? `${this.publicUrl.replace(/^https:/, "wss:")}/retell/${this.secret}` : null;
  }

  private read(): Stored {
    try {
      return JSON.parse(readFileSync(join(this.deps.dataDir, BRIDGE_FILE), "utf8")) as Stored;
    } catch {
      return {};
    }
  }

  private write(stored: Stored): void {
    writeFileAtomic(join(this.deps.dataDir, BRIDGE_FILE), `${JSON.stringify(stored, null, 2)}\n`, { mode: 0o600 });
  }

  private async api(method: string, path: string, body?: unknown): Promise<Record<string, unknown>> {
    const response = await this.doFetch(`${API}${path}`, {
      method,
      headers: { authorization: `Bearer ${this.deps.apiKey()}`, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(15_000),
    });
    const json = await response.json().catch(() => ({})) as Record<string, unknown>;
    if (!response.ok) {
      const message = typeof json.message === "string" ? json.message : `HTTP ${response.status}`;
      throw new Error(`Retell ${path.split("/")[1]} failed: ${message}`.slice(0, 300));
    }
    return json;
  }

  /** The local socket server: only the Retell path, nothing else. */
  private listen(): Promise<number> {
    if (this.server) return Promise.resolve(this.port);
    const server = createServer((_req, res) => {
      res.writeHead(404, { connection: "close" }).end();
    });
    server.on("upgrade", (req, socket, head) => {
      const match = /^\/retell\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_-]{1,128})$/.exec(new URL(req.url ?? "/", "http://x").pathname);
      const call = match && match[1] === this.secret ? this.calls.get(match[2]!) : undefined;
      if (!match || !call || call.expires < Date.now()) {
        socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
        return;
      }
      const ws = acceptWebSocket(req, socket, head);
      if (!ws) return;
      this.sockets.add(socket);
      socket.once("close", () => this.sockets.delete(socket));
      const session = new RetellLlmSession({
        send: (message) => ws.send(JSON.stringify(message)),
        answerer: this.deps.answererFor(call, match[2]!),
        greeting: this.deps.greetingFor?.(call) ?? "",
        log: this.log,
      });
      ws.onMessage((text) => session.receive(text));
      ws.onClose(() => session.close());
      session.open();
    });
    return new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        this.server = server;
        this.port = (server.address() as { port: number }).port;
        resolve(this.port);
      });
    });
  }

  private startTunnel(port: number): Promise<string> {
    const binary = this.deps.cloudflared();
    if (!binary) return Promise.reject(new Error("cloudflared is not available on this computer"));
    const child = this.deps.spawnTunnel?.(binary, port)
      ?? spawn(binary, ["tunnel", "--no-autoupdate", "--url", `http://127.0.0.1:${port}`], { stdio: ["ignore", "pipe", "pipe"] });
    this.tunnel = child;
    return new Promise((resolve, reject) => {
      let seen = "";
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error("the call tunnel did not start in time"));
      }, TUNNEL_TIMEOUT_MS);
      const read = (chunk: Buffer) => {
        seen = (seen + chunk.toString("utf8")).slice(-8_192);
        const url = TRYCLOUDFLARE.exec(seen)?.[0];
        if (url) {
          clearTimeout(timer);
          resolve(url);
        }
      };
      child.stdout?.on("data", read);
      child.stderr?.on("data", read);
      child.once("exit", () => {
        clearTimeout(timer);
        if (this.tunnel === child) {
          this.tunnel = null;
          this.publicUrl = null;
        }
        reject(new Error("the call tunnel stopped"));
      });
      child.once("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
  }

  /** A brand-new quick-tunnel name takes a moment to appear in public DNS;
   * handing it to Retell before then would fail the call. */
  private async waitForPublicDns(host: string): Promise<void> {
    const resolves = this.deps.resolvesPublicly ?? (async (name: string) => {
      const resolver = new Resolver({ timeout: 2_000, tries: 1 });
      resolver.setServers(["1.1.1.1", "8.8.8.8"]);
      try {
        return (await resolver.resolve4(name)).length > 0;
      } catch {
        return false;
      }
    });
    const deadline = Date.now() + 25_000;
    while (Date.now() < deadline) {
      if (await resolves(host)) return;
      await new Promise((resolve) => setTimeout(resolve, 1_500));
    }
    throw new Error("the call tunnel's address is not reachable yet; try the call again in a minute");
  }

  /** Make sure the bridge agent exists and points at a live tunnel; returns
   * the agent id to call. */
  async ensureAgent(): Promise<string> {
    this.starting ??= (async () => {
      const port = await this.listen();
      if (!this.publicUrl || !this.tunnel) {
        const url = await this.startTunnel(port);
        await this.waitForPublicDns(new URL(url).host);
        this.publicUrl = url;
      }
      const llmUrl = this.socketBase()!;
      const source = this.deps.sourceAgentId();
      const stored = this.read();
      if (!stored.agentId || stored.sourceAgentId !== source) {
        const agent = await this.api("GET", `/get-agent/${encodeURIComponent(source)}`);
        const voiceId = typeof agent.voice_id === "string" ? agent.voice_id : "";
        if (!voiceId) throw new Error("your Retell agent has no voice to copy");
        const created = await this.api("POST", "/create-agent", {
          agent_name: "ASTER bridge (answers with your ASTER bot)",
          voice_id: voiceId,
          response_engine: { type: "custom-llm", llm_websocket_url: llmUrl },
        });
        if (typeof created.agent_id !== "string") throw new Error("Retell did not return the bridge agent");
        this.write({ agentId: created.agent_id, sourceAgentId: source, voiceId, llmUrl });
        return created.agent_id;
      }
      if (stored.llmUrl !== llmUrl) {
        await this.api("PATCH", `/update-agent/${encodeURIComponent(stored.agentId)}`, {
          response_engine: { type: "custom-llm", llm_websocket_url: llmUrl },
        });
        this.write({ ...stored, llmUrl });
      }
      return stored.agentId;
    })().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  /** Allow Retell to connect for this call id (it must come from our own
   * create-web-call). */
  registerCall(callId: string, call: BridgeCall): void {
    const now = Date.now();
    for (const [id, entry] of this.calls) if (entry.expires < now) this.calls.delete(id);
    this.calls.set(callId, { ...call, expires: now + CALL_TTL_MS });
  }

  /** Start the tunnel and bridge agent ahead of the first call: a new quick
   * tunnel name can take a minute to resolve on some networks, and a call
   * placed before then could not reach ASTER. Errors only log. */
  warm(): void {
    void this.ensureAgent().then(
      () => this.log("[Retell] call bridge ready"),
      (error: Error) => this.log(`[Retell] call bridge not ready: ${error.message}`),
    );
  }

  async close(): Promise<void> {
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
    // SIGKILL: on SIGTERM cloudflared drains for 30 s and outlives the server.
    this.tunnel?.kill("SIGKILL");
    this.tunnel = null;
    this.publicUrl = null;
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
    this.server = null;
  }
}
