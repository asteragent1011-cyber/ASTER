// Retell AI web calls for the chat header phone button.
//
// The harness creates the call with the workspace's Retell key and agent
// (POST /api/retell/call, server/routes/retell.ts) and answers only the call's
// short-lived access token. The SDK then joins the call's audio directly with
// Retell over WebRTC. The SDK is loaded on the first call so the chat bundle
// does not carry it.
import { useSyncExternalStore } from "react";

import { api } from "@/state/store";
import { speaker } from "./tts/index";
import { voiceMode } from "./voice-mode";

export type RetellCallStatus = "idle" | "connecting" | "listening" | "speaking" | "ended" | "error";

export type RetellCallSnapshot = {
  status: RetellCallStatus;
  botId?: string;
  threadId?: string;
  muted?: boolean;
  /** When the call went live, for the elapsed-time readout. */
  startedAt?: number;
  error?: string;
};

export type RetellCallStart = {
  botId: string;
  threadId: string;
  /** Short context for the Retell agent's prompt ({{bot_name}} etc). */
  variables?: Record<string, string>;
};

type CreatedCall = {
  accessToken: string;
  callId?: string;
  transport?: "gateway" | "livekit";
  url?: string;
  iceServers?: RTCIceServer[];
};

/** The slice of RetellWebClient this controller drives. */
export type RetellClientLike = {
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  startCall(config: { accessToken: string; callId?: string; transport?: "gateway" | "livekit"; url?: string; iceServers?: RTCIceServer[] }): Promise<void>;
  stopCall(): void;
  mute(): void;
  unmute(): void;
};

export type RetellCallDeps = {
  createCall: (body: { variables?: Record<string, string>; metadata: Record<string, string> }) => Promise<CreatedCall>;
  createClient: () => Promise<RetellClientLike>;
  /** Other audio owners to silence first. */
  silenceOthers: () => void;
  /** Ask for the microphone before a call is created: the SDK reports a
   * denial only as "Error starting call", and a call created without a
   * microphone just times out on Retell's side. */
  requestMicrophone: () => Promise<void>;
};

const IDLE: RetellCallSnapshot = { status: "idle" };

/** The harness's refusal text when it sent one; SDK errors otherwise. */
export function retellErrorText(error: unknown): string {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  if (/NotAllowedError|Permission denied|permission/i.test(message)) return "Microphone access was blocked. Allow it for ASTER and try again.";
  return message || "The call connection failed.";
}

function microphoneErrorText(error: unknown): string {
  const name = (error as { name?: unknown })?.name;
  if (name === "NotFoundError" || name === "OverconstrainedError") return "No microphone was found. Connect one and try again.";
  if (name === "NotReadableError") return "The microphone is in use by another app.";
  if (name === "NoMediaDevices") return "Calls need a secure page (https or this computer) for the microphone.";
  return "Microphone access was blocked. Allow it for ASTER and try again.";
}

export class RetellCallController {
  private snapshot: RetellCallSnapshot = IDLE;
  private watchers = new Set<() => void>();
  private client: RetellClientLike | null = null;
  /** Bumped per call so a late event from an earlier call is ignored. */
  private generation = 0;

  constructor(private deps: RetellCallDeps) {}

  subscribe = (fn: () => void) => {
    this.watchers.add(fn);
    return () => { this.watchers.delete(fn); };
  };

  get state() { return this.snapshot; }

  private set(next: RetellCallSnapshot) {
    this.snapshot = next;
    for (const watcher of Array.from(this.watchers)) watcher();
  }

  private patch(generation: number, next: Partial<RetellCallSnapshot>) {
    if (generation !== this.generation) return;
    this.set({ ...this.snapshot, ...next });
  }

  get active(): boolean {
    return ["connecting", "listening", "speaking"].includes(this.snapshot.status);
  }

  async start(options: RetellCallStart): Promise<void> {
    this.stop();
    // one audio owner at a time: hands-free voice mode and read-aloud stop
    this.deps.silenceOthers();
    const generation = ++this.generation;
    this.set({ status: "connecting", botId: options.botId, threadId: options.threadId, muted: false });
    try {
      try {
        await this.deps.requestMicrophone();
      } catch (error) {
        throw new Error(microphoneErrorText(error));
      }
      if (generation !== this.generation) return;
      const [call, client] = await Promise.all([
        this.deps.createCall({
          ...(options.variables ? { variables: options.variables } : {}),
          metadata: { aster_bot_id: options.botId, aster_thread_id: options.threadId },
        }),
        this.deps.createClient(),
      ]);
      if (generation !== this.generation) return;
      this.client = client;
      client.on("call_started", () => this.patch(generation, { status: "listening", startedAt: Date.now(), error: undefined }));
      client.on("agent_start_talking", () => this.patch(generation, { status: "speaking" }));
      client.on("agent_stop_talking", () => this.patch(generation, { status: "listening" }));
      client.on("call_ended", () => {
        if (generation !== this.generation) return;
        this.client = null;
        if (this.snapshot.status !== "error") this.patch(generation, { status: "ended" });
      });
      client.on("error", (error) => this.fail(generation, error));
      await client.startCall({
        accessToken: call.accessToken,
        ...(call.callId ? { callId: call.callId } : {}),
        ...(call.transport ? { transport: call.transport } : {}),
        ...(call.url ? { url: call.url } : {}),
        ...(call.iceServers ? { iceServers: call.iceServers } : {}),
      });
    } catch (error) {
      this.fail(generation, error);
    }
  }

  private fail(generation: number, error: unknown) {
    if (generation !== this.generation) return;
    console.warn("[Retell] call failed:", error);
    const client = this.client;
    this.client = null;
    try { client?.stopCall(); } catch { /* already gone */ }
    this.patch(generation, { status: "error", error: retellErrorText(error) });
  }

  toggleMute(): void {
    if (!this.client || !["listening", "speaking"].includes(this.snapshot.status)) return;
    const muted = !this.snapshot.muted;
    if (muted) this.client.mute();
    else this.client.unmute();
    this.set({ ...this.snapshot, muted });
  }

  /** Hang up. Leaving is what ends a web call. */
  stop(): void {
    const client = this.client;
    this.client = null;
    const wasActive = this.active;
    this.generation++;
    if (wasActive) this.set({ ...this.snapshot, status: "ended" });
    try { client?.stopCall(); } catch { /* already gone */ }
  }

  /** Clear an ended or failed call's bar. */
  dismiss(): void {
    if (this.active) return;
    this.generation++;
    this.set(IDLE);
  }
}

export const retellCall = new RetellCallController({
  createCall: (body) => api<CreatedCall>("/api/retell/call", { method: "POST", body: JSON.stringify(body), timeoutMs: 20_000 }),
  createClient: async () => {
    const { RetellWebClient } = await import("retell-client-js-sdk");
    return new RetellWebClient() as unknown as RetellClientLike;
  },
  silenceOthers: () => {
    voiceMode.stop();
    speaker.stop();
  },
  requestMicrophone: async () => {
    if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error("navigator.mediaDevices is unavailable"), { name: "NoMediaDevices" });
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    for (const track of stream.getTracks()) track.stop();
  },
});

export function useRetellCall(): RetellCallSnapshot {
  return useSyncExternalStore(retellCall.subscribe, () => retellCall.state, () => retellCall.state);
}
