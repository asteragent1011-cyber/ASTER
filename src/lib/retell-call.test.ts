import { describe, expect, it, vi } from "vitest";

import { RetellCallController, retellErrorText, type RetellCallDeps, type RetellClientLike } from "./retell-call";

class FakeClient implements RetellClientLike {
  listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  startCall = vi.fn(async () => { this.emit("call_started"); });
  stopCall = vi.fn(() => {});
  mute = vi.fn();
  unmute = vi.fn();
  on(event: string, listener: (...args: unknown[]) => void) {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
    return this;
  }
  emit(event: string, ...args: unknown[]) {
    for (const listener of this.listeners.get(event) ?? []) listener(...args);
  }
}

function setup(overrides: Partial<RetellCallDeps> = {}) {
  const client = new FakeClient();
  const deps: RetellCallDeps = {
    createCall: vi.fn(async () => ({ accessToken: "token", callId: "call_1", transport: "gateway" as const, iceServers: [] })),
    createClient: vi.fn(async () => client),
    silenceOthers: vi.fn(),
    requestMicrophone: vi.fn(async () => {}),
    ...overrides,
  };
  return { controller: new RetellCallController(deps), client, deps };
}

const START = { botId: "b1", threadId: "t1", variables: { bot_name: "Koda" } };

describe("RetellCallController", () => {
  it("creates the call on the harness, joins it, and follows the agent's turns", async () => {
    const { controller, client, deps } = setup();
    await controller.start(START);
    expect(deps.silenceOthers).toHaveBeenCalled();
    expect(deps.createCall).toHaveBeenCalledWith({ variables: { bot_name: "Koda" }, metadata: { aster_bot_id: "b1", aster_thread_id: "t1" } });
    expect(client.startCall).toHaveBeenCalledWith({ accessToken: "token", callId: "call_1", transport: "gateway", iceServers: [] });
    expect(controller.state).toMatchObject({ status: "listening", botId: "b1", threadId: "t1" });
    expect(controller.state.startedAt).toBeTypeOf("number");

    client.emit("agent_start_talking");
    expect(controller.state.status).toBe("speaking");
    client.emit("agent_stop_talking");
    expect(controller.state.status).toBe("listening");
    client.emit("call_ended");
    expect(controller.state.status).toBe("ended");
  });

  it("mutes and unmutes only a live call", async () => {
    const { controller, client } = setup();
    controller.toggleMute();
    expect(client.mute).not.toHaveBeenCalled();
    await controller.start(START);
    controller.toggleMute();
    expect(client.mute).toHaveBeenCalledOnce();
    expect(controller.state.muted).toBe(true);
    controller.toggleMute();
    expect(client.unmute).toHaveBeenCalledOnce();
    expect(controller.state.muted).toBe(false);
  });

  it("hangs up, and ignores the stale client's late events", async () => {
    const { controller, client } = setup();
    await controller.start(START);
    controller.stop();
    expect(client.stopCall).toHaveBeenCalledOnce();
    expect(controller.state.status).toBe("ended");
    client.emit("agent_start_talking");
    client.emit("error", new Error("late"));
    expect(controller.state.status).toBe("ended");
    controller.dismiss();
    expect(controller.state).toEqual({ status: "idle" });
  });

  it("shows the harness's setup error and never joins", async () => {
    const { controller, client } = setup({ createCall: vi.fn(async () => { throw new Error("Retell calls are not set up."); }) });
    await controller.start(START);
    expect(controller.state).toMatchObject({ status: "error", error: "Retell calls are not set up." });
    expect(client.startCall).not.toHaveBeenCalled();
  });

  it("asks for the microphone first and creates no call when it is blocked", async () => {
    const { controller, client, deps } = setup({ requestMicrophone: vi.fn(async () => { throw Object.assign(new Error("Permission denied"), { name: "NotAllowedError" }); }) });
    await controller.start(START);
    expect(controller.state).toMatchObject({ status: "error" });
    expect(controller.state.error).toMatch(/Microphone access was blocked/);
    expect(deps.createCall).not.toHaveBeenCalled();
    expect(client.startCall).not.toHaveBeenCalled();
  });

  it("says when no microphone is connected", async () => {
    const { controller } = setup({ requestMicrophone: vi.fn(async () => { throw Object.assign(new Error("none"), { name: "NotFoundError" }); }) });
    await controller.start(START);
    expect(controller.state.error).toMatch(/No microphone/);
  });

  it("turns a blocked microphone into an actionable message and leaves the call", async () => {
    const { controller, client } = setup();
    client.startCall.mockImplementationOnce(async () => { throw Object.assign(new Error("Permission denied"), { name: "NotAllowedError" }); });
    await controller.start(START);
    expect(controller.state.status).toBe("error");
    expect(controller.state.error).toMatch(/Microphone access was blocked/);
    expect(client.stopCall).toHaveBeenCalled();
  });

  it("a hang-up while connecting wins over the call that arrives later", async () => {
    let resolve: ((value: { accessToken: string }) => void) | undefined;
    const { controller, client } = setup({ createCall: vi.fn(() => new Promise<{ accessToken: string }>((done) => { resolve = done; })) });
    const starting = controller.start(START);
    expect(controller.state.status).toBe("connecting");
    // let the microphone check settle so the call request is in flight
    await Promise.resolve();
    await Promise.resolve();
    controller.stop();
    resolve?.({ accessToken: "token" });
    await starting;
    expect(client.startCall).not.toHaveBeenCalled();
    expect(controller.state.status).toBe("ended");
  });
});

describe("retellErrorText", () => {
  it("falls back to a generic message", () => {
    expect(retellErrorText(undefined)).toBe("The call connection failed.");
    expect(retellErrorText(new Error("Agent not found"))).toBe("Agent not found");
  });
});
