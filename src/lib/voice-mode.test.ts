import { beforeEach, describe, expect, it, vi } from "vitest";

import { speaker } from "./tts/index";
import { browserSpeechRecognitionAvailable, VOICE_ENDPOINT_MS, voiceMode } from "./voice-mode";

class FakeRecognition {
  static instance: FakeRecognition;
  continuous = false;
  interimResults = false;
  lang = "";
  onresult: ((event: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null = null;
  onerror: ((event: { error?: string }) => void) | null = null;
  onend: (() => void) | null = null;
  start = vi.fn();
  stop = vi.fn();
  abort = vi.fn();

  constructor() { FakeRecognition.instance = this; }
}

describe("voice mode browser transport", () => {
  beforeEach(() => {
    voiceMode.stop();
    vi.stubGlobal("window", { SpeechRecognition: FakeRecognition, navigator: { language: "en-US" } });
  });

  it("submits one final transcript and enters processing", () => {
    const submit = vi.fn();
    const onTranscript = vi.fn();
    voiceMode.start({ botId: "bot", threadId: "thread", submit, onTranscript });
    const recognition = FakeRecognition.instance;
    recognition.onresult?.({ resultIndex: 0, results: [{ isFinal: false, 0: { transcript: "hello ASTER" } }] });
    recognition.onend?.();
    recognition.onend?.();

    expect(browserSpeechRecognitionAvailable()).toBe(true);
    expect(onTranscript).toHaveBeenCalledWith("hello ASTER");
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit).toHaveBeenCalledWith("hello ASTER");
    expect(voiceMode.state.status).toBe("processing");
  });

  it("stops without submitting an interrupted session", () => {
    const submit = vi.fn();
    voiceMode.start({ botId: "bot", threadId: "thread", submit, onTranscript: vi.fn() });
    const recognition = FakeRecognition.instance;
    voiceMode.stop();
    recognition.onend?.();

    expect(submit).not.toHaveBeenCalled();
    expect(voiceMode.state.status).toBe("stopped");
  });
});

describe("voice mode replies", () => {
  beforeEach(() => {
    voiceMode.stop();
    vi.restoreAllMocks();
    vi.stubGlobal("window", { SpeechRecognition: FakeRecognition, navigator: { language: "en-US" } });
  });

  function startAndSubmit() {
    voiceMode.start({ botId: "bot", threadId: "thread", submit: vi.fn(), onTranscript: vi.fn() });
    const recognition = FakeRecognition.instance;
    recognition.onresult?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: "hello" } }] });
    recognition.onend?.();
    expect(voiceMode.state.status).toBe("processing");
  }

  it("asks the speaker for the system-voice fallback and listens again after speaking", async () => {
    const speak = vi.spyOn(speaker, "speak").mockResolvedValue();
    startAndSubmit();

    expect(voiceMode.handleAssistantResponse("thread", "m1", "Hi!", "bot")).toBe(true);
    await vi.waitFor(() => expect(voiceMode.state.status).toBe("listening"));
    expect(speak).toHaveBeenCalledWith("Hi!", expect.objectContaining({ botId: "bot", messageId: "m1", systemVoiceFallback: true }));
  });

  it("shows why a reply was not spoken instead of silently listening again", async () => {
    vi.spyOn(speaker, "speak").mockResolvedValue();
    vi.spyOn(speaker, "state", "get").mockReturnValue({ status: "idle", error: "the voice service returned 500" });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    startAndSubmit();

    voiceMode.handleAssistantResponse("thread", "m2", "Hi!", "bot");
    await vi.waitFor(() => expect(voiceMode.state.status).toBe("error"));
    expect(voiceMode.state.error).toContain("the voice service returned 500");
    expect(warn).toHaveBeenCalledWith("[Voice] reply was not spoken:", "the voice service returned 500");
  });
});

describe("voice mode native transport", () => {
  beforeEach(() => {
    voiceMode.stop();
    vi.restoreAllMocks();
  });

  it("asks the Mac recognizer to end the turn on silence, then submits it", () => {
    let onEnd: ((info: { code: number; reason?: string }) => void) | undefined;
    let onTranscript: ((line: { text: string }) => void) | undefined;
    const speechStart = vi.fn(async () => {});
    vi.stubGlobal("window", {
      ogb: {
        speechStart,
        speechStop: vi.fn(async () => {}),
        onSpeechTranscript: (cb: typeof onTranscript) => { onTranscript = cb; return () => {}; },
        onSpeechEnd: (cb: typeof onEnd) => { onEnd = cb; return () => {}; },
      },
    });
    const submit = vi.fn();
    voiceMode.start({ botId: "bot", threadId: "thread", submit, onTranscript: vi.fn() });

    expect(speechStart).toHaveBeenCalledWith({ endpointMs: VOICE_ENDPOINT_MS });
    onTranscript?.({ text: "testing reply something" });
    onEnd?.({ code: 0, reason: "completed" });
    expect(submit).toHaveBeenCalledWith("testing reply something");
    expect(voiceMode.state.status).toBe("processing");
  });
});
